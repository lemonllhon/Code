import type * as Ts from "typescript";
import { resolveTargetSymbol, type RenameNameNode } from "./rename-ts-members.js";

type HeritageContainer = Ts.ClassLikeDeclaration | Ts.InterfaceDeclaration;

/**
 * 根因：将对象字面量属性/简写/方法/访问器重命名为 `__proto__` 无 TS 诊断报错，但会改变运行时原型链与自有属性枚举语义。
 * 修复依据：检测目标符号声明或当前发生点位于对象字面量属性位时禁止重命名为 `__proto__`。
 */
export function assertValidObjectPropertyName(
  ts: typeof Ts,
  beforeNode: RenameNameNode,
  symBefore: Ts.Symbol | undefined,
  newName: string,
  reject: (reason: string) => never,
): void {
  if (newName !== "__proto__") return;
  const isObjectLiteralMemberNode = (node: Ts.Node): boolean => {
    const parent = node.parent;
    if (!parent || !ts.isObjectLiteralExpression(parent.parent)) return false;
    return (
      (ts.isPropertyAssignment(parent) ||
        ts.isShorthandPropertyAssignment(parent) ||
        ts.isMethodDeclaration(parent) ||
        ts.isGetAccessorDeclaration(parent) ||
        ts.isSetAccessorDeclaration(parent)) &&
      parent.name === node
    );
  };
  const symbolHasObjectLiteralDecl = Boolean(
    symBefore?.declarations?.some((decl) => {
      if (!ts.isObjectLiteralExpression(decl.parent)) return false;
      return (
        ts.isPropertyAssignment(decl) ||
        ts.isShorthandPropertyAssignment(decl) ||
        ts.isMethodDeclaration(decl) ||
        ts.isGetAccessorDeclaration(decl) ||
        ts.isSetAccessorDeclaration(decl)
      );
    }),
  );
  if (isObjectLiteralMemberNode(beforeNode) || symbolHasObjectLiteralDecl) {
    reject('Cannot rename object literal property to "__proto__".');
  }
}

export function requiresWorkspaceCompleteness(
  ts: typeof Ts,
  renamedBeforeSymbols: ReadonlySet<Ts.Symbol>,
): boolean {
  for (const sym of renamedBeforeSymbols) {
    for (const decl of sym.declarations ?? []) {
      if (
        ts.isClassElement(decl) ||
        ts.isTypeElement(decl) ||
        (ts.isParameter(decl) &&
          ts.isConstructorDeclaration(decl.parent) &&
          ts.isParameterPropertyDeclaration(decl, decl.parent))
      ) {
        return true;
      }
      const modFlags = ts.getCombinedModifierFlags(decl);
      if (modFlags & (ts.ModifierFlags.Export | ts.ModifierFlags.ExportDefault)) return true;
      if (
        ts.isExportSpecifier(decl) ||
        ts.isExportAssignment(decl) ||
        ts.isModuleDeclaration(decl)
      ) {
        return true;
      }
      const sf = decl.getSourceFile();
      if (!ts.isExternalModule(sf) && ts.isSourceFile(decl.parent)) return true;
      if (
        !ts.isExternalModule(sf) &&
        ts.isVariableDeclaration(decl) &&
        ts.isVariableDeclarationList(decl.parent) &&
        ts.isVariableStatement(decl.parent.parent) &&
        ts.isSourceFile(decl.parent.parent.parent)
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasStaticModifier(ts: typeof Ts, decl: Ts.Node): boolean {
  return Boolean(
    ts.canHaveModifiers(decl) &&
    ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword),
  );
}

function findDefaultLibInterfaceType(
  ts: typeof Ts,
  checker: Ts.TypeChecker,
  program: Ts.Program,
  name: string,
): Ts.Type | undefined {
  for (const sf of program.getSourceFiles()) {
    if (!program.isSourceFileDefaultLibrary(sf)) continue;
    for (const stmt of sf.statements) {
      if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === name) {
        const sym = checker.getSymbolAtLocation(stmt.name);
        if (sym) return checker.getDeclaredTypeOfSymbol(sym);
      }
    }
  }
  return undefined;
}

/**
 * 根因：子类/父类继承冲突检查在 `noLib: true` 或跨文件基类未进入图时放行内建原型成员（Array.pop / Error.toString / Object.toString）或无法验证继承链的改名。
 * 修复依据：结合标准库运行时基类（Object/Function）与继承链上所有基类/派生类双向校验，出现无法解析的继承子句或标准库缺失时 fail-closed 拒绝。
 */
export function verifyClassAndInterfaceHierarchy(
  ts: typeof Ts,
  checkerBefore: Ts.TypeChecker,
  beforeProgram: Ts.Program,
  newName: string,
  renamedBeforeSymbols: ReadonlySet<Ts.Symbol>,
  libLoaded: boolean,
  reject: (reason: string) => never,
): void {
  const renamedDecls = new Set<Ts.Declaration>();
  for (const sym of renamedBeforeSymbols) {
    for (const decl of sym.declarations ?? []) renamedDecls.add(decl);
  }
  const targets: Array<{ owner: HeritageContainer; isStatic: boolean }> = [];
  for (const decl of renamedDecls) {
    if (ts.isConstructorDeclaration(decl)) continue;
    if (ts.isClassElement(decl) && ts.isClassLike(decl.parent) && decl.name) {
      targets.push({ owner: decl.parent, isStatic: hasStaticModifier(ts, decl) });
    } else if (
      ts.isParameter(decl) &&
      ts.isConstructorDeclaration(decl.parent) &&
      ts.isClassLike(decl.parent.parent) &&
      ts.isParameterPropertyDeclaration(decl, decl.parent)
    ) {
      targets.push({ owner: decl.parent.parent, isStatic: false });
    } else if (ts.isTypeElement(decl) && ts.isInterfaceDeclaration(decl.parent) && decl.name) {
      targets.push({ owner: decl.parent, isStatic: false });
    }
  }
  if (!targets.length) return;
  if (!libLoaded) {
    reject(
      `Cannot verify built-in prototype overrides for rename to "${newName}" without TypeScript standard libraries.`,
    );
  }

  const isPartOfRename = (prop: Ts.Symbol | undefined) =>
    Boolean(
      prop &&
      (renamedBeforeSymbols.has(prop) || prop.declarations?.some((decl) => renamedDecls.has(decl))),
    );

  const objectProtoType = findDefaultLibInterfaceType(ts, checkerBefore, beforeProgram, "Object");
  const functionProtoType = findDefaultLibInterfaceType(
    ts,
    checkerBefore,
    beforeProgram,
    "Function",
  );

  const checkContainerOwnOrInherited = (
    container: HeritageContainer,
    isStatic: boolean,
    reason: string,
  ) => {
    const sym =
      (container.name ? checkerBefore.getSymbolAtLocation(container.name) : undefined) ??
      (container as { symbol?: Ts.Symbol }).symbol;
    if (!isStatic) {
      const instType = sym
        ? checkerBefore.getDeclaredTypeOfSymbol(sym)
        : checkerBefore.getTypeAtLocation(container);
      const hit = checkerBefore.getPropertyOfType(instType, newName);
      if (hit && !isPartOfRename(hit)) reject(reason);
    } else if (ts.isClassLike(container) && sym) {
      const statType = checkerBefore.getTypeOfSymbolAtLocation(sym, container);
      const hit = checkerBefore.getPropertyOfType(statType, newName);
      if (hit && !isPartOfRename(hit)) reject(reason);
    }
  };

  const inspectHierarchy = (start: HeritageContainer, staticOnlyExtends: boolean) => {
    const visited = new Set<HeritageContainer>();
    let unresolvedHeritage = false;
    const visit = (cur: HeritageContainer) => {
      for (const clause of cur.heritageClauses ?? []) {
        if (staticOnlyExtends && clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const expr of clause.types) {
          const instType = checkerBefore.getTypeAtLocation(expr);
          const rawSym = instType.getSymbol() ?? checkerBefore.getSymbolAtLocation(expr.expression);
          const targetSym = resolveTargetSymbol(ts, checkerBefore, rawSym);
          const decls = (targetSym?.declarations ?? []).filter(
            (decl): decl is HeritageContainer =>
              ts.isClassLike(decl) || ts.isInterfaceDeclaration(decl),
          );
          if (
            !decls.length &&
            (instType.getProperties().length === 0 || (instType.flags & ts.TypeFlags.Any) !== 0)
          ) {
            unresolvedHeritage = true;
          }
          for (const decl of decls) {
            if (!visited.has(decl)) {
              visited.add(decl);
              visit(decl);
            }
          }
        }
      }
    };
    visit(start);
    return { ancestors: visited, unresolvedHeritage };
  };

  const allContainers: HeritageContainer[] = [];
  for (const sf of beforeProgram.getSourceFiles()) {
    if (sf.isDeclarationFile && beforeProgram.isSourceFileDefaultLibrary(sf)) continue;
    const walk = (node: Ts.Node) => {
      if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) allContainers.push(node);
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }

  for (const { owner, isStatic } of targets) {
    const upReason = `Rename to "${newName}" overrides or collides with an existing or inherited member.`;
    if (ts.isClassLike(owner)) {
      if (newName === "__proto__") reject(upReason);
      const objectHit =
        objectProtoType && checkerBefore.getPropertyOfType(objectProtoType, newName);
      if (objectHit && !isPartOfRename(objectHit)) reject(upReason);
      if (isStatic) {
        if (newName === "prototype") reject(upReason);
        const fnHit =
          functionProtoType && checkerBefore.getPropertyOfType(functionProtoType, newName);
        if (fnHit && !isPartOfRename(fnHit)) reject(upReason);
      }
    }

    checkContainerOwnOrInherited(owner, isStatic, upReason);
    const ownerHierarchy = inspectHierarchy(owner, isStatic);
    if (ownerHierarchy.unresolvedHeritage) {
      reject(
        `Cannot prove rename to "${newName}" is safe across an unresolved base class or interface.`,
      );
    }
    for (const container of [owner, ...ownerHierarchy.ancestors]) {
      if (container !== owner) checkContainerOwnOrInherited(container, isStatic, upReason);
      for (const clause of container.heritageClauses ?? []) {
        if (isStatic && clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const expr of clause.types) {
          const clauseType = isStatic
            ? checkerBefore.getTypeAtLocation(expr.expression)
            : checkerBefore.getTypeAtLocation(expr);
          const hit = checkerBefore.getPropertyOfType(clauseType, newName);
          if (hit && !isPartOfRename(hit)) reject(upReason);
        }
      }
    }
    const downReason = `Rename to "${newName}" collides with a member on a derived class or sub-interface.`;
    for (const sub of allContainers) {
      if (sub === owner) continue;
      const subHierarchy = inspectHierarchy(sub, isStatic);
      if (subHierarchy.ancestors.has(owner)) {
        checkContainerOwnOrInherited(sub, isStatic, downReason);
        if (subHierarchy.unresolvedHeritage) {
          reject(
            `Cannot prove rename to "${newName}" is safe on derived type with unresolved heritage.`,
          );
        }
      } else if (subHierarchy.unresolvedHeritage) {
        // 未能解析基类的派生容器自身若含有目标同名成员，说明可能存在断链的多态遮蔽风险，按 fail-closed 拒绝。
        checkContainerOwnOrInherited(sub, isStatic, downReason);
      }
    }
  }
}
