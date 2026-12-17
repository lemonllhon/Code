import { canonPyName } from "./rename-python-expr.js";
import { mapAfterOffsetToBefore, type RenamedFileSnapshot } from "./rename-ts-host.js";
import {
  buildPythonScopeTree,
  type PyClassInfo,
  type PyIdent,
  type PyScope,
  type PyScopeTree,
  type PySymbol,
} from "./rename-python-scope.js";

interface ResolvedPyUnit extends PyScopeTree {
  readonly identByStart: ReadonlyMap<number, PyIdent>;
  resolve(scope: PyScope, canonName: string, refOffset?: number): PySymbol;
}

function isPrivateMangledRaw(raw: string): boolean {
  const norm = raw.normalize("NFKC");
  return norm.startsWith("__") && !norm.endsWith("__");
}

function analyzePython(source: string): ResolvedPyUnit {
  const tree = buildPythonScopeTree(source);
  const { moduleScope, scopes, idents } = tree;
  const syntaxErrors = [...tree.syntaxErrors];
  const unboundSymbols = new Map<string, PySymbol>();

  for (const s of scopes) {
    for (const g of s.globalDefs) moduleScope.defs.add(g);
  }

  const scopeSym = (s: PyScope, name: string): PySymbol => {
    let sym = s.symbols.get(name);
    if (!sym) {
      sym = { key: `${s.id}:${name}` };
      s.symbols.set(name, sym);
    }
    return sym;
  };
  const unboundSym = (tag: string, name: string): PySymbol => {
    const k = `${tag}:${name}`;
    let sym = unboundSymbols.get(k);
    if (!sym) {
      sym = { key: k };
      unboundSymbols.set(k, sym);
    }
    return sym;
  };
  const resolve = (scope: PyScope, name: string, refOffset?: number): PySymbol => {
    if (scope.globals.has(name)) return scopeSym(moduleScope, name);
    if (scope.nonlocals.has(name)) {
      for (let p = scope.parent; p && p.kind !== "module"; p = p.parent) {
        if (
          p.kind !== "class" &&
          !p.globals.has(name) &&
          (p.defs.has(name) || p.nonlocals.has(name))
        ) {
          return resolve(p, name, refOffset);
        }
      }
      return unboundSym("nonlocal", name);
    }
    if (scope.kind === "class") {
      const defPos = scope.defPositions.get(name);
      if (defPos !== undefined) {
        if (refOffset === undefined || defPos <= refOffset) {
          return scopeSym(scope, name);
        }
        // 根因：类体后文存在同名赋值时，CPython 在编译期将名称标为类局部并生成 LOAD_NAME（而非 LOAD_CLASSDEREF），
        // 运行时在前文读取处跳过所有外层函数闭包，直接回退到模块全局或内建命名空间。
        return moduleScope.defs.has(name)
          ? scopeSym(moduleScope, name)
          : unboundSym("builtin", name);
      }
    } else if (scope.defs.has(name)) {
      return scopeSym(scope, name);
    }
    for (let p = scope.parent; p; p = p.parent) {
      if (p.kind === "class") continue;
      if (p.kind === "module") {
        return p.defs.has(name) ? scopeSym(p, name) : unboundSym("builtin", name);
      }
      if (p.globals.has(name)) return scopeSym(moduleScope, name);
      if (p.defs.has(name)) return scopeSym(p, name);
    }
    return unboundSym("builtin", name);
  };

  for (const s of scopes) {
    for (const nl of s.nonlocals) {
      if (resolve(s, nl).key.startsWith("nonlocal:")) {
        syntaxErrors.push(`Invalid nonlocal declaration "${nl}": no enclosing binding found.`);
      }
    }
    if (s.needsClassCell) {
      for (
        let p: PyScope | undefined = s;
        p && p.kind !== "class" && p.kind !== "module";
        p = p.parent
      ) {
        if (
          (p.kind === "function" || p.kind === "comprehension") &&
          (p.defs.has("__class__") || p.globals.has("__class__"))
        ) {
          syntaxErrors.push(
            'Binding "__class__" shadows the implicit class closure cell used by super().',
          );
          break;
        }
      }
    }
  }

  const identByStart = new Map<number, PyIdent>();
  for (const id of idents) {
    if (id.lexical) id.symbol = resolve(id.scope, id.canonName, id.start);
    identByStart.set(id.start, id);
  }
  return { ...tree, syntaxErrors, identByStart, resolve };
}

function hasEnclosingWildcardImport(scope: PyScope): boolean {
  for (let cur: PyScope | undefined = scope; cur; cur = cur.parent) {
    if (cur.hasWildcardImport) return true;
  }
  return false;
}

/**
 * 根因：`basedpyright` 的 `textDocument/rename` 仅重写引用标识符，未检查 Python 闭包捕获、推导式海象重绑定、类私有改写、NFKC 等价与类体顺序遮蔽。
 * 修复依据：结合 Python 3 词法/表达式/符号表规则（LEGB、NFKC、mangling、class-body definition order、`global`/`nonlocal`/`__class__`）与 fail-closed 降级完成验证。
 */
export function verifyPythonRename(
  newName: string,
  files: readonly RenamedFileSnapshot[],
  reject: (reason: string) => never,
): void {
  const canonNew = newName.normalize("NFKC");
  const occurrences: Array<{ symBefore: PySymbol; symAfter: PySymbol }> = [];
  const units: Array<{
    before: ResolvedPyUnit;
    after: ResolvedPyUnit;
    file: RenamedFileSnapshot;
    renamedClassScopes: Set<PyScope>;
    renamedAttrSpans: Set<number>;
  }> = [];

  for (const file of files) {
    if (!/\.pyi?$/iu.test(file.filePath)) continue;
    const before = analyzePython(file.before);
    const after = analyzePython(file.after);
    if (after.syntaxErrors.length > before.syntaxErrors.length) {
      reject(
        after.syntaxErrors[before.syntaxErrors.length] ??
          `Rename to "${newName}" produces Python syntax errors.`,
      );
    }
    if (before.syntaxErrors.length > 0 && file.spans.length > 0) {
      reject(`Cannot verify rename to "${newName}" safely: ${before.syntaxErrors[0]}`);
    }

    const renamedClassScopes = new Set<PyScope>();
    const renamedAttrSpans = new Set<number>();
    const nonLexicalClasses = new Set<string | undefined>();
    let nonLexicalPrivateBefore: boolean | undefined;
    let nonLexicalPrivateAfter: boolean | undefined;

    for (const span of file.spans) {
      const beforeNode = before.idents.find(
        (id) => id.start >= span.beforeStart && id.end <= span.beforeEnd,
      );
      const afterNode = after.idents.find(
        (id) =>
          id.start >= span.afterStart &&
          id.end <= span.afterEnd &&
          id.text.normalize("NFKC") === canonNew,
      );
      if (!beforeNode || !afterNode) {
        const inTrivia = before.nonCodeRanges.some(
          (r) => span.beforeStart >= r.start && span.beforeEnd <= r.end,
        );
        if (!inTrivia) reject(`Rename to "${newName}" produces an invalid Python identifier.`);
        continue;
      }
      if (
        hasEnclosingWildcardImport(beforeNode.scope) ||
        hasEnclosingWildcardImport(afterNode.scope)
      ) {
        reject(`Cannot verify rename to "${newName}" safely in scope containing wildcard import.`);
      }
      if (beforeNode.scope.kind === "class" && beforeNode.isDef) {
        renamedClassScopes.add(beforeNode.scope);
      }
      if (beforeNode.lexical !== afterNode.lexical) {
        reject(`Rename to "${newName}" changes Python identifier binding context.`);
      }
      if (beforeNode.lexical && beforeNode.symbol && afterNode.symbol) {
        occurrences.push({ symBefore: beforeNode.symbol, symAfter: afterNode.symbol });
      } else if (!beforeNode.lexical && !beforeNode.isKwarg) {
        renamedAttrSpans.add(beforeNode.start);
        nonLexicalClasses.add(beforeNode.enclosingClassName);
        const privBefore = isPrivateMangledRaw(beforeNode.text);
        const privAfter = isPrivateMangledRaw(afterNode.text);
        if (privBefore !== privAfter) {
          reject(`Rename to "${newName}" crosses Python class private name-mangling boundary.`);
        }
        nonLexicalPrivateBefore ??= privBefore;
        nonLexicalPrivateAfter ??= privAfter;
      }
    }

    if ((nonLexicalPrivateBefore || nonLexicalPrivateAfter) && nonLexicalClasses.size > 1) {
      reject(`Rename to "${newName}" alters private attribute visibility across classes.`);
    }

    if (renamedAttrSpans.size > 0) {
      for (const cls of before.classes) {
        const renamedInClass = before.idents.some(
          (id) =>
            renamedAttrSpans.has(id.start) &&
            !id.lexical &&
            id.enclosingClassName === cls.className,
        );
        if (!renamedInClass) continue;
        const mangledNew = canonPyName(newName, cls.className);
        const collidesWithUneditedAttr = before.idents.some(
          (id) =>
            !renamedAttrSpans.has(id.start) &&
            id.enclosingClassName === cls.className &&
            !id.lexical &&
            id.canonName === mangledNew,
        );
        if (collidesWithUneditedAttr || cls.classScope.defs.has(mangledNew)) {
          reject(`Rename to "${newName}" collides with existing private or class attribute.`);
        }
      }
    }

    // 检查函数形参改名是否与同一函数调用处既有未编辑的 **kw 关键字参数碰撞（如 f(1, value=2)）。
    for (const fn of before.funcs) {
      const hasRenamedParam = file.spans.some((sp) =>
        [...fn.paramStarts].some((ps) => ps >= sp.beforeStart && ps < sp.beforeEnd),
      );
      if (!hasRenamedParam) continue;
      const fnCanon = canonPyName(fn.nameTok.text, fn.nameScope.enclosingClassName);
      const fnSym = before.resolve(fn.nameScope, fnCanon, fn.nameTok.start);
      for (const call of before.calls) {
        if (!call.calleeTok) continue;
        const calleeCanon = canonPyName(call.calleeTok.text, call.scope.enclosingClassName);
        const matchesFn = call.calleeIsAttr
          ? fn.nameScope.kind === "class" && calleeCanon === fnCanon
          : before.resolve(call.scope, calleeCanon, call.calleeTok.start) === fnSym;
        if (!matchesFn) continue;
        const targetKw = canonPyName(newName, call.scope.enclosingClassName);
        const collides = call.kwargs.some(
          (kw) =>
            kw.canonName === targetKw &&
            !file.spans.some((sp) => kw.tok.start >= sp.beforeStart && kw.tok.end <= sp.beforeEnd),
        );
        if (collides) {
          reject(
            `Rename to "${newName}" conflicts with existing keyword argument "${newName}" in call to "${fn.nameTok.text}".`,
          );
        }
      }
    }

    units.push({ before, after, file, renamedClassScopes, renamedAttrSpans });
  }

  for (let i = 0; i < occurrences.length; i++) {
    for (let j = i + 1; j < occurrences.length; j++) {
      const a = occurrences[i]!;
      const b = occurrences[j]!;
      if ((a.symBefore === b.symBefore) !== (a.symAfter === b.symAfter)) {
        reject(`Rename to "${newName}" changes variable scope or shadows references.`);
      }
    }
  }

  const renamedBefore = new Set(occurrences.map((o) => o.symBefore));
  const renamedAfter = new Set(occurrences.map((o) => o.symAfter));

  for (const unit of units) {
    if (renamedAfter.size > 0) {
      for (const afterIdent of unit.after.idents) {
        if (!afterIdent.lexical || !afterIdent.symbol || !renamedAfter.has(afterIdent.symbol)) {
          continue;
        }
        if (
          unit.file.spans.some(
            (s) => afterIdent.start >= s.afterStart && afterIdent.end <= s.afterEnd,
          )
        ) {
          continue;
        }
        const beforeStart = mapAfterOffsetToBefore(afterIdent.start, unit.file.spans);
        const beforeIdent =
          beforeStart >= 0 ? unit.before.identByStart.get(beforeStart) : undefined;
        if (!beforeIdent?.symbol || !renamedBefore.has(beforeIdent.symbol)) {
          reject(
            `Rename to "${newName}" captures or conflicts with an existing "${newName}" reference.`,
          );
        }
      }
    }

    if (unit.renamedClassScopes.size > 0) {
      const classBySym = new Map<PySymbol, PyClassInfo>();
      for (const cls of unit.before.classes) {
        classBySym.set(unit.before.resolve(cls.classSymbolScope, cls.className), cls);
      }
      const ancestorsOf = (cls: PyClassInfo) => {
        const out = new Set<PyClassInfo>();
        const walk = (cur: PyClassInfo) => {
          for (const ref of cur.baseRefs) {
            const target = classBySym.get(
              unit.before.resolve(ref.scope, ref.tok.text.normalize("NFKC"), ref.tok.start),
            );
            if (target && !out.has(target)) {
              out.add(target);
              walk(target);
            }
          }
        };
        walk(cls);
        return out;
      };
      for (const cls of unit.before.classes) {
        const isRenamedOwner = unit.renamedClassScopes.has(cls.classScope);
        const ancestors = ancestorsOf(cls);
        const targetCanon = canonPyName(newName, cls.className);
        if (isRenamedOwner) {
          for (const anc of [cls, ...ancestors]) {
            const ancTargetCanon = canonPyName(newName, anc.className);
            if (
              (anc.classScope.defs.has(ancTargetCanon) || anc.attrNames.has(ancTargetCanon)) &&
              !unit.renamedClassScopes.has(anc.classScope)
            ) {
              reject(
                `Rename to "${newName}" overrides or collides with an inherited class member.`,
              );
            }
          }
        } else if (
          (cls.classScope.defs.has(targetCanon) || cls.attrNames.has(targetCanon)) &&
          [...ancestors].some((a) => unit.renamedClassScopes.has(a.classScope))
        ) {
          reject(`Rename to "${newName}" collides with a member on a derived class.`);
        }
      }
    }
  }
}
