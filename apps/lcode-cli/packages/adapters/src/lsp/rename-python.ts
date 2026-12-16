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
  resolve(scope: PyScope, name: string): PySymbol;
}

function analyzePython(source: string): ResolvedPyUnit {
  const tree = buildPythonScopeTree(source);
  const { moduleScope, idents } = tree;
  const unboundSymbols = new Map<string, PySymbol>();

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
  const resolve = (scope: PyScope, name: string): PySymbol => {
    if (scope.globals.has(name)) return scopeSym(moduleScope, name);
    if (scope.nonlocals.has(name)) {
      for (let p = scope.parent; p && p.kind !== "module"; p = p.parent) {
        if (
          p.kind !== "class" &&
          !p.globals.has(name) &&
          (p.defs.has(name) || p.nonlocals.has(name))
        ) {
          return resolve(p, name);
        }
      }
      return unboundSym("nonlocal", name);
    }
    if (scope.defs.has(name)) return scopeSym(scope, name);
    for (let p = scope.parent; p; p = p.parent) {
      if (p.kind === "class") continue;
      if (p.kind === "module") {
        return p.defs.has(name) || p.globals.has(name)
          ? scopeSym(p, name)
          : unboundSym("builtin", name);
      }
      if (p.globals.has(name)) return scopeSym(moduleScope, name);
      if (p.defs.has(name)) return scopeSym(p, name);
    }
    return unboundSym("builtin", name);
  };

  const identByStart = new Map<number, PyIdent>();
  for (const id of idents) {
    if (id.lexical) id.symbol = resolve(id.scope, id.text);
    identByStart.set(id.start, id);
  }
  return { ...tree, identByStart, resolve };
}

/**
 * 根因：`basedpyright` 的 `textDocument/rename` 仅重写引用标识符，未检查 Python 闭包捕获与 LEGB 词法作用域遮蔽（如外层参数 `user` 改为内层 `def f(id)` 的 `id` 后静默改变返回值）。
 * 修复依据：按 Python 3 两遍符号表（LEGB，跳过嵌套类体作用域）对比修改前后的词法绑定等价关系、未编辑同名标识符反向捕获及类继承成员覆盖。
 */
export function verifyPythonRename(
  newName: string,
  files: readonly RenamedFileSnapshot[],
  reject: (reason: string) => never,
): void {
  const occurrences: Array<{ symBefore: PySymbol; symAfter: PySymbol }> = [];
  const units: Array<{
    before: ResolvedPyUnit;
    after: ResolvedPyUnit;
    file: RenamedFileSnapshot;
    renamedClassScopes: Set<PyScope>;
  }> = [];

  for (const file of files) {
    if (!/\.pyi?$/iu.test(file.filePath)) continue;
    const before = analyzePython(file.before);
    const after = analyzePython(file.after);
    const renamedClassScopes = new Set<PyScope>();

    for (const span of file.spans) {
      const beforeNode = before.idents.find(
        (id) => id.start >= span.beforeStart && id.end <= span.beforeEnd,
      );
      const afterNode = after.idents.find(
        (id) => id.start >= span.afterStart && id.end <= span.afterEnd && id.text === newName,
      );
      if (!beforeNode || !afterNode) {
        const inTrivia = before.nonCodeRanges.some(
          (r) => span.beforeStart >= r.start && span.beforeEnd <= r.end,
        );
        if (!inTrivia) reject(`Rename to "${newName}" produces an invalid Python identifier.`);
        continue;
      }
      if (beforeNode.scope.kind === "class" && beforeNode.isDef) {
        renamedClassScopes.add(beforeNode.scope);
      }
      if (beforeNode.lexical !== afterNode.lexical) {
        reject(`Rename to "${newName}" changes Python identifier binding context.`);
      }
      if (beforeNode.lexical && beforeNode.symbol && afterNode.symbol) {
        occurrences.push({ symBefore: beforeNode.symbol, symAfter: afterNode.symbol });
      }
    }
    units.push({ before, after, file, renamedClassScopes });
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
        if (!afterIdent.lexical || afterIdent.text !== newName || !afterIdent.symbol) continue;
        if (
          unit.file.spans.some(
            (s) => afterIdent.start >= s.afterStart && afterIdent.end <= s.afterEnd,
          )
        )
          continue;
        if (!renamedAfter.has(afterIdent.symbol)) continue;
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
            const target = classBySym.get(unit.before.resolve(ref.scope, ref.tok.text));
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
        if (isRenamedOwner) {
          for (const anc of [cls, ...ancestors]) {
            if (anc.classScope.defs.has(newName) && !unit.renamedClassScopes.has(anc.classScope)) {
              reject(
                `Rename to "${newName}" overrides or collides with an inherited class member.`,
              );
            }
          }
        } else if (
          cls.classScope.defs.has(newName) &&
          [...ancestors].some((a) => unit.renamedClassScopes.has(a.classScope))
        ) {
          reject(`Rename to "${newName}" collides with a member on a derived class.`);
        }
      }
    }
  }
}
