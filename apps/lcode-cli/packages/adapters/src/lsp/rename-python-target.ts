import type { PyCallee } from "./rename-python-callee.js";
import { moduleNamesForPyFile, pyImportTargetsFile, pyPathKey } from "./rename-python-discovery.js";
import {
  canonPyName,
  type PyCallInfo,
  type PyFuncInfo,
  type PyImportBinding,
  type PyScope,
  type PyScopeTree,
  type PySymbol,
} from "./rename-python-expr.js";

export interface ResolvedPythonUnit extends PyScopeTree {
  readonly resolve: (scope: PyScope, canonName: string, refOffset?: number) => PySymbol;
}

interface CallContext {
  workspaceRoot: string;
  defFile: string;
  defUnit: ResolvedPythonUnit;
  fn: PyFuncInfo;
  callerFile: string;
  callerUnit: ResolvedPythonUnit;
  call: PyCallInfo;
  reexportPackages: ReadonlySet<string>;
}

// 同名形参可以遮蔽外层导入，只靠拼写会把普通函数误判为标准库 partial。
function visibleImports(
  { callerUnit }: CallContext,
  scope: PyScope,
  start: number,
): PyImportBinding[] {
  const scopes = new Set<PyScope>();
  for (let s: PyScope | undefined = scope; s; s = s.parent) scopes.add(s);
  return callerUnit.imports.filter((imp) => {
    if (!scopes.has(imp.scope)) return false;
    if (!imp.localName) return true;
    const local = canonPyName(imp.localName, imp.scope.enclosingClassName);
    return callerUnit.resolve(imp.scope, local) === callerUnit.resolve(scope, local, start);
  });
}

function isPartial(callee: PyCallee, imports: PyImportBinding[]): boolean {
  const localName = callee.chain[0]!;
  return imports.some((imp) => {
    if (imp.localName !== localName || imp.level !== 0 || imp.module !== "functools") return false;
    return callee.isAttribute
      ? imp.kind === "module" && callee.chain.length === 2 && callee.nameTok.text === "partial"
      : imp.kind === "from" && imp.importedName === "partial";
  });
}

// 只有能证实为另一个类，才排除同名方法。工厂调用和未知基类仍按可能相关处理。
function receiverMayMatch(ctx: CallContext, callee: PyCallee): boolean {
  const owner = ctx.fn.nameScope.enclosingClassName;
  if (!owner || !callee.receiverClass) return true;
  const seen = new Set<string>();
  const inherits = (name: string): boolean => {
    const canonical = canonPyName(name);
    if (canonical === canonPyName(owner)) return true;
    if (seen.has(canonical)) return false;
    const matches = ctx.callerUnit.classes.filter((c) => c.className === canonical);
    const cls = matches[0];
    if (!cls || matches.length !== 1 || cls.hasUnknownBase) return true;
    seen.add(canonical);
    return cls.baseRefs.some((ref) => ref.callee.isAttribute || inherits(ref.callee.chain[0]!));
  };
  return inherits(callee.receiverClass);
}

function isTargetModule(ctx: CallContext, imp: PyImportBinding): boolean {
  return (
    pyImportTargetsFile(imp, ctx.callerFile, ctx.defFile, ctx.workspaceRoot) ||
    (imp.level === 0 && ctx.reexportPackages.has(imp.module))
  );
}

function matchesModuleMember(
  ctx: CallContext,
  callee: PyCallee,
  imports: PyImportBinding[],
  name: string,
): boolean {
  if (callee.chain.length < 2 || callee.nameTok.text !== name) return false;
  const base = callee.chain[0]!;
  const prefix = callee.chain.slice(1, -1).join(".");
  return imports.some((imp) => {
    if (imp.localName !== base) return false;
    if (imp.kind === "module") {
      const full = imp.module.startsWith(base + ".")
        ? callee.chain.slice(0, -1).join(".")
        : prefix
          ? imp.module + "." + prefix
          : imp.module;
      return (
        moduleNamesForPyFile(ctx.workspaceRoot, ctx.defFile).has(full) ||
        ctx.reexportPackages.has(full)
      );
    }
    if (imp.kind !== "from") return false;
    const extra = prefix ? imp.importedName + "." + prefix : imp.importedName;
    return pyImportTargetsFile(imp, ctx.callerFile, ctx.defFile, ctx.workspaceRoot, extra);
  });
}

export function pythonTargetName(fn: PyFuncInfo): string {
  if (fn.nameScope.kind === "class" && fn.nameTok.text === "__init__") {
    return fn.nameScope.enclosingClassName ?? fn.nameTok.text;
  }
  return fn.nameTok.text;
}

export function callMatchesFunction(ctx: CallContext): boolean {
  const { call, callerFile, callerUnit, defFile, defUnit, fn } = ctx;
  if (!call.callee) return false;
  const imports = visibleImports(ctx, call.scope, call.callee.nameTok.start);
  // partial 的关键字绑定在首个实参上。构造函数通过类名及其导入别名匹配，沿用同一套归属校验。
  const callee = isPartial(call.callee, imports) ? call.firstArgument : call.callee;
  if (!callee) return false;
  const sameFile = pyPathKey(callerFile) === pyPathKey(defFile);
  if (
    fn.nameScope.kind === "class" &&
    callee.isAttribute &&
    callee.nameTok.text === fn.nameTok.text
  ) {
    return (
      receiverMayMatch(ctx, callee) && (sameFile || imports.some((imp) => isTargetModule(ctx, imp)))
    );
  }
  const name = pythonTargetName(fn);
  const constructor = fn.nameScope.kind === "class" && fn.nameTok.text === "__init__";
  const scope = constructor ? fn.nameScope.parent : fn.nameScope;
  if (!scope) return false;
  // 继承而未覆盖 __init__ 的子类也会把关键字交给原签名。沿同一调用单元的基类符号回溯，
  // 遇到子类自有初始化方法时立即停止，该方法中的显式 super 调用由普通属性调用独立检查。
  const pending = [{ scope: call.scope, callee }];
  const seen = new Set<PySymbol>();
  while (pending.length) {
    const ref = pending.pop()!;
    const refImports =
      ref.callee === callee ? imports : visibleImports(ctx, ref.scope, ref.callee.nameTok.start);
    if (ref.callee.isAttribute) {
      if (scope.kind === "module" && matchesModuleMember(ctx, ref.callee, refImports, name))
        return true;
      continue;
    }
    const localName = ref.callee.chain[0]!;
    const localSym = callerUnit.resolve(
      ref.scope,
      canonPyName(localName, ref.scope.enclosingClassName),
      ref.callee.nameTok.start,
    );
    if (seen.has(localSym)) continue;
    seen.add(localSym);
    if (sameFile) {
      if (
        localSym ===
        defUnit.resolve(scope, canonPyName(name, scope.enclosingClassName), fn.nameTok.start)
      )
        return true;
    } else if (
      scope.kind === "module" &&
      refImports.some((imp) => {
        const named =
          imp.kind === "from" && imp.localName === localName && imp.importedName === name;
        const wildcard =
          imp.kind === "wildcard" && localName === name && localSym.key.startsWith("builtin:");
        return (named || wildcard) && isTargetModule(ctx, imp);
      })
    )
      return true;
    if (!constructor) break;
    for (const cls of callerUnit.classes) {
      if (
        !cls.classScope.defs.has("__init__") &&
        callerUnit.resolve(cls.classSymbolScope, cls.className) === localSym
      ) {
        pending.push(...cls.baseRefs);
      }
    }
  }
  return false;
}
