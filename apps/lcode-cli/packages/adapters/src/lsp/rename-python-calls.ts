import { basename, extname } from "node:path";
import {
  collectPyReexportPackages,
  discoverPythonWorkspaceSources,
  discoverPythonWorkspaceSourcesSync,
  isPySourceFile,
  moduleNamesForPyFile,
  pyImportTargetsFile,
  pyPathKey,
  type ExtraPythonSource,
  type PythonWorkspaceDiscovery,
} from "./rename-python-discovery.js";
import {
  canonPyName,
  type PyCallInfo,
  type PyFuncInfo,
  type PyImportBinding,
  type PyParamInfo,
  type PyScope,
  type PyScopeTree,
  type PySymbol,
} from "./rename-python-expr.js";
import type { RenamedSpan } from "./rename-ts-host.js";

export { discoverPythonWorkspaceSources, type ExtraPythonSource, type PythonWorkspaceDiscovery };

export interface ResolvedPythonUnit extends PyScopeTree {
  readonly resolve: (scope: PyScope, canonName: string, refOffset?: number) => PySymbol;
}

const pathKey = pyPathKey;
const moduleNamesForFile = moduleNamesForPyFile;
const importTargetsFile = pyImportTargetsFile;
const collectReexportPackages = collectPyReexportPackages;

function resolveAliasName(scope: PyScope, name: string): string {
  let curName = name;
  const seen = new Set<string>();
  for (let hop = 0; hop < 4 && !seen.has(curName); hop++) {
    seen.add(curName);
    const canon = canonPyName(curName, scope.enclosingClassName);
    let next: string | undefined;
    for (let s: PyScope | undefined = scope; s; s = s.parent) {
      const hit = s.aliases.get(canon);
      if (hit) {
        next = hit;
        break;
      }
      if (s.defs.has(canon)) break;
    }
    if (!next) break;
    curName = next;
  }
  return curName;
}

function findVisibleImports(unit: ResolvedPythonUnit, scope: PyScope): PyImportBinding[] {
  const scopes = new Set<PyScope>();
  for (let s: PyScope | undefined = scope; s; s = s.parent) scopes.add(s);
  return unit.imports.filter((imp) => scopes.has(imp.scope));
}

function callMatchesFunction(params: {
  workspaceRoot: string;
  defFile: string;
  defUnit: ResolvedPythonUnit;
  fn: PyFuncInfo;
  callerFile: string;
  callerUnit: ResolvedPythonUnit;
  call: PyCallInfo;
  reexportPackages: ReadonlySet<string>;
}): boolean {
  const { workspaceRoot, defFile, defUnit, fn, callerFile, callerUnit, call, reexportPackages } =
    params;
  if (!call.calleeTok) return false;
  const fnName = fn.nameTok.text;
  const fnCanon = canonPyName(fnName, fn.nameScope.enclosingClassName);
  const sameFile = pathKey(defFile) === pathKey(callerFile);

  if (sameFile) {
    const fnSym = defUnit.resolve(fn.nameScope, fnCanon, fn.nameTok.start);
    if (call.calleeIsAttr) {
      return (
        fn.nameScope.kind === "class" &&
        canonPyName(call.calleeTok.text, call.scope.enclosingClassName) === fnCanon
      );
    }
    const resolvedName = resolveAliasName(call.scope, call.calleeTok.text);
    const calleeCanon = canonPyName(resolvedName, call.scope.enclosingClassName);
    return callerUnit.resolve(call.scope, calleeCanon, call.calleeTok.start) === fnSym;
  }

  const visibleImports = findVisibleImports(callerUnit, call.scope);
  if (!call.calleeIsAttr) {
    if (fn.nameScope.kind !== "module") return false;
    const localName = resolveAliasName(call.scope, call.calleeTok.text);
    const localSym = callerUnit.resolve(
      call.scope,
      canonPyName(localName, call.scope.enclosingClassName),
      call.calleeTok.start,
    );
    for (const imp of visibleImports) {
      if (imp.kind === "from" && imp.localName === localName && imp.importedName === fnName) {
        const impSym = callerUnit.resolve(
          imp.scope,
          canonPyName(localName, imp.scope.enclosingClassName),
        );
        if (impSym !== localSym) continue;
        if (
          importTargetsFile(imp, callerFile, defFile, workspaceRoot) ||
          (imp.level === 0 && reexportPackages.has(imp.module))
        ) {
          return true;
        }
      } else if (
        imp.kind === "wildcard" &&
        localName === fnName &&
        localSym.key.startsWith("builtin:") &&
        (importTargetsFile(imp, callerFile, defFile, workspaceRoot) ||
          (imp.level === 0 && reexportPackages.has(imp.module)))
      ) {
        return true;
      }
    }
    return false;
  }

  // 属性调用：`billing.total(...)`、`pkg.billing.total(...)` 或类方法 `obj.method(...)`
  if (canonPyName(call.calleeTok.text, call.scope.enclosingClassName) !== fnCanon) return false;
  if (fn.nameScope.kind === "module" && call.calleeChain.length >= 2) {
    const baseName = resolveAliasName(call.scope, call.calleeChain[0]!);
    const attrPrefix = call.calleeChain.slice(1, -1).join(".");
    for (const imp of visibleImports) {
      if (imp.kind === "module" && imp.localName === baseName) {
        const fullMod = attrPrefix ? `${imp.module}.${attrPrefix}` : imp.module;
        if (
          moduleNamesForFile(workspaceRoot, defFile).has(fullMod) ||
          reexportPackages.has(fullMod)
        ) {
          return true;
        }
      } else if (imp.kind === "from" && imp.localName === baseName) {
        const extra = attrPrefix ? `${imp.importedName}.${attrPrefix}` : imp.importedName;
        if (importTargetsFile(imp, callerFile, defFile, workspaceRoot, extra)) return true;
      }
    }
    return false;
  }
  if (fn.nameScope.kind === "class") {
    const ownerClass = fn.nameScope.enclosingClassName;
    return visibleImports.some(
      (imp) =>
        importTargetsFile(imp, callerFile, defFile, workspaceRoot) ||
        (imp.kind === "from" &&
          Boolean(ownerClass) &&
          imp.importedName === ownerClass &&
          (importTargetsFile(imp, callerFile, defFile, workspaceRoot) ||
            (imp.level === 0 && reexportPackages.has(imp.module)))),
    );
  }
  return false;
}

export interface EditablePythonEntry {
  readonly filePath: string;
  readonly before: string;
  readonly spans: readonly RenamedSpan[];
}

/**
 * 根因：basedpyright 在重命名 `/` 之前的仅限位置形参（如 `def fee(amount: int, /, **options)`）时，
 * 会一并把调用点传给 `**options` 的同名关键字参数 `fee(5, amount=2)` 错改为 `price=2`，静默篡改业务字典键。
 * 修复依据：按形参种类识别仅限位置形参，逐个核验调用点关键字编辑，精准裁剪错误关键字编辑，同时完整保留普通关键字形参的调用改名。
 */
export function selectPrunedPositionalOnlyKwargStarts(params: {
  workspaceRoot: string;
  entries: readonly EditablePythonEntry[];
  analyze: (source: string) => ResolvedPythonUnit;
}): Map<string, Set<number>> {
  const { workspaceRoot, entries, analyze } = params;
  const prunedByFile = new Map<string, Set<number>>();
  const pyEntries = entries.filter((e) => isPySourceFile(e.filePath));
  if (!pyEntries.length) return prunedByFile;

  const parsed = pyEntries.map((entry) => ({ entry, unit: analyze(entry.before) }));
  const renamedParams: Array<{
    filePath: string;
    unit: ResolvedPythonUnit;
    fn: PyFuncInfo;
    param: PyParamInfo;
  }> = [];

  for (const { entry, unit } of parsed) {
    for (const fn of unit.funcs) {
      for (const param of fn.params) {
        if (entry.spans.some((sp) => sp.beforeStart >= param.start && sp.beforeEnd <= param.end)) {
          renamedParams.push({ filePath: entry.filePath, unit, fn, param });
        }
      }
    }
  }
  const posOnlyParams = renamedParams.filter((item) => item.param.kind === "positional_only");
  if (!posOnlyParams.length) return prunedByFile;
  const kwBindableParams = renamedParams.filter(
    (item) => item.param.kind === "positional_or_keyword" || item.param.kind === "keyword_only",
  );
  const allRenamedArePosOnly = kwBindableParams.length === 0;
  const posOnlyNames = new Set(posOnlyParams.map((item) => item.param.canonName));
  const allUnits = parsed.map(({ entry, unit }) => ({ filePath: entry.filePath, unit }));

  const matchList = (
    list: typeof posOnlyParams,
    callerFile: string,
    callerUnit: ResolvedPythonUnit,
    call: PyCallInfo,
    kwCanon: string,
  ) =>
    list.some(
      (item) =>
        item.param.canonName === kwCanon &&
        callMatchesFunction({
          workspaceRoot,
          defFile: item.filePath,
          defUnit: item.unit,
          fn: item.fn,
          callerFile,
          callerUnit,
          call,
          reexportPackages: collectReexportPackages(
            workspaceRoot,
            item.filePath,
            item.fn.nameTok.text,
            allUnits,
          ),
        }),
    );

  for (const { entry, unit } of parsed) {
    for (const call of unit.calls) {
      for (const kw of call.kwargs) {
        if (
          !entry.spans.some((sp) => sp.beforeStart === kw.tok.start && sp.beforeEnd === kw.tok.end)
        )
          continue;
        const hitPosOnly = matchList(posOnlyParams, entry.filePath, unit, call, kw.canonName);
        const hitKwBindable = matchList(kwBindableParams, entry.filePath, unit, call, kw.canonName);
        if (
          (hitPosOnly || (allRenamedArePosOnly && posOnlyNames.has(kw.canonName))) &&
          !hitKwBindable
        ) {
          let set = prunedByFile.get(pathKey(entry.filePath));
          if (!set) {
            set = new Set();
            prunedByFile.set(pathKey(entry.filePath), set);
          }
          set.add(kw.tok.start);
        }
      }
    }
  }
  return prunedByFile;
}

/**
 * 根因：此前形参碰撞校验只扫描本次补丁中的单文件，且只识别显式 `k=v` 参数，遗漏跨文件调用方（如 `main.py` 调用 `total(tax=2)`）
 * 及已知键字典展开（`total(**{"tax": 2})`、`total(**dict(tax=2))`），导致无诊断下静默改变实参绑定或运行时报重复参数 TypeError。
 * 修复依据：当可按关键字绑定的形参改名时，遍历本文件与工作区未编辑 `.py`/`.pyi` 调用方，校验显式关键字与已知键字典展开是否碰撞。
 */
export function verifyPythonParameterCallCollisions(params: {
  workspaceRoot: string;
  newName: string;
  editedUnits: ReadonlyArray<{
    filePath: string;
    spans: readonly RenamedSpan[];
    before: ResolvedPythonUnit;
  }>;
  extraPythonFiles?: readonly ExtraPythonSource[];
  extraPythonComplete?: boolean;
  extraPythonIncompleteReason?: string;
  analyze: (source: string) => ResolvedPythonUnit;
  reject: (reason: string) => never;
}): void {
  const { workspaceRoot, newName, editedUnits, analyze, reject } = params;
  const targetFuncs: Array<{ filePath: string; unit: ResolvedPythonUnit; fn: PyFuncInfo }> = [];
  for (const edited of editedUnits) {
    for (const fn of edited.before.funcs) {
      const hasRenamedKwBindableParam = fn.params.some(
        (p) =>
          (p.kind === "positional_or_keyword" || p.kind === "keyword_only") &&
          edited.spans.some((sp) => p.start >= sp.beforeStart && p.start < sp.beforeEnd),
      );
      if (hasRenamedKwBindableParam) {
        targetFuncs.push({ filePath: edited.filePath, unit: edited.before, fn });
      }
    }
  }
  if (!targetFuncs.length) return;

  const needsCrossFile = targetFuncs.some(
    (t) => t.fn.nameScope.kind === "module" || t.fn.nameScope.kind === "class",
  );
  const editedPaths = editedUnits.map((u) => u.filePath);
  const discovery: PythonWorkspaceDiscovery = !needsCrossFile
    ? { files: [], complete: true }
    : params.extraPythonFiles !== undefined
      ? {
          files: params.extraPythonFiles,
          complete: params.extraPythonComplete ?? true,
          incompleteReason: params.extraPythonIncompleteReason,
        }
      : discoverPythonWorkspaceSourcesSync(workspaceRoot, editedPaths);

  const hintTokens = new Set<string>();
  for (const t of targetFuncs) {
    hintTokens.add(t.fn.nameTok.text);
    const stem = basename(t.filePath, extname(t.filePath));
    if (stem && stem !== "__init__") hintTokens.add(stem);
    if (t.fn.nameScope.enclosingClassName) hintTokens.add(t.fn.nameScope.enclosingClassName);
  }

  const parsedExtras: Array<{
    filePath: string;
    unit: ResolvedPythonUnit;
    spans: readonly RenamedSpan[];
  }> = [];
  for (const extra of discovery.files) {
    const relevant =
      /__init__\.pyi?$/iu.test(extra.filePath) ||
      [...hintTokens].some((tok) => extra.text.includes(tok));
    if (!relevant) continue;
    parsedExtras.push({ filePath: extra.filePath, unit: analyze(extra.text), spans: [] });
  }

  const allCallers = [
    ...editedUnits.map((u) => ({ filePath: u.filePath, unit: u.before, spans: u.spans })),
    ...parsedExtras,
  ];

  for (const target of targetFuncs) {
    const reexportPackages = collectReexportPackages(
      workspaceRoot,
      target.filePath,
      target.fn.nameTok.text,
      allCallers,
    );
    for (const caller of allCallers) {
      for (const call of caller.unit.calls) {
        if (
          !callMatchesFunction({
            workspaceRoot,
            defFile: target.filePath,
            defUnit: target.unit,
            fn: target.fn,
            callerFile: caller.filePath,
            callerUnit: caller.unit,
            call,
            reexportPackages,
          })
        ) {
          continue;
        }
        const targetKw = canonPyName(newName, call.scope.enclosingClassName);
        const explicitConflict = call.kwargs.some(
          (kw) =>
            kw.canonName === targetKw &&
            !caller.spans.some(
              (sp) => kw.tok.start >= sp.beforeStart && kw.tok.end <= sp.beforeEnd,
            ),
        );
        const unpackedConflict = call.unpackedKwargKeys.some(
          (key) => canonPyName(key, call.scope.enclosingClassName) === targetKw,
        );
        if (explicitConflict || unpackedConflict) {
          reject(
            `Rename to "${newName}" conflicts with existing keyword argument "${newName}" in call to "${target.fn.nameTok.text}".`,
          );
        }
      }
    }
  }

  if (needsCrossFile && !discovery.complete) {
    reject(
      discovery.incompleteReason ??
        `Python workspace rename verification for "${newName}" is incomplete.`,
    );
  }
}
