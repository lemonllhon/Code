import type * as Ts from "typescript";

type HeritageContainer = Ts.ClassLikeDeclaration | Ts.InterfaceDeclaration;

// TypeScript 类型空间中不可作为类型别名、接口、类、枚举或类型参数名称的内置/上下文类型关键字。
const TS_RESERVED_TYPE_NAMES: ReadonlySet<string> = new Set([
  "any",
  "unknown",
  "never",
  "void",
  "undefined",
  "null",
  "boolean",
  "number",
  "bigint",
  "string",
  "symbol",
  "object",
  "intrinsic",
  "unique",
  "readonly",
  "keyof",
  "typeof",
  "infer",
  "is",
  "asserts",
  "this",
]);

export function resolveTargetSymbol(ts: typeof Ts, checker: Ts.TypeChecker, symbol?: Ts.Symbol) {
  if (!symbol) return undefined;
  if (symbol.flags & ts.SymbolFlags.Alias) {
    try {
      return checker.getAliasedSymbol(symbol);
    } catch (aliasError) {
      // 未解析模块上的悬空别名无法展开时退回别名符号本身做等价判断。
      void aliasError;
      return symbol;
    }
  }
  return symbol;
}

export function isSpanInsideCommentOrLiteral(
  ts: typeof Ts,
  sf: Ts.SourceFile,
  start: number,
  end: number,
): boolean {
  const text = sf.text;
  let matched = false;
  const inComments = (ranges: readonly Ts.CommentRange[] | undefined) =>
    Boolean(ranges?.some((r) => start >= r.pos && end <= r.end));
  const visit = (node: Ts.Node) => {
    if (matched || end < node.getFullStart() || start > node.getEnd()) return;
    if (
      inComments(ts.getLeadingCommentRanges(text, node.getFullStart())) ||
      inComments(ts.getTrailingCommentRanges(text, node.getEnd()))
    ) {
      matched = true;
      return;
    }
    if (
      (ts.isStringLiteralLike(node) ||
        node.kind === ts.SyntaxKind.TemplateHead ||
        node.kind === ts.SyntaxKind.TemplateMiddle ||
        node.kind === ts.SyntaxKind.TemplateTail ||
        node.kind === ts.SyntaxKind.JsxText) &&
      start >= node.getStart(sf) &&
      end <= node.getEnd()
    ) {
      matched = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!matched && inComments(ts.getLeadingCommentRanges(text, sf.endOfFileToken.getFullStart()))) {
    return true;
  }
  return matched;
}

function isTypeSpaceDeclaration(ts: typeof Ts, decl: Ts.Node): boolean {
  return (
    ts.isTypeAliasDeclaration(decl) ||
    ts.isInterfaceDeclaration(decl) ||
    ts.isClassLike(decl) ||
    ts.isEnumDeclaration(decl) ||
    ts.isTypeParameterDeclaration(decl) ||
    ts.isModuleDeclaration(decl)
  );
}

/**
 * 根因：`export type Pending = ...` 重命名为 `string` 时，类型引用退化为内置类型关键字节点而非普通 Identifier，此前仅靠旧冲突码集合漏判 TS2457。
 * 修复依据：按声明上下文识别类型空间声明（type/interface/class/enum/typeParameter/namespace），直接拒绝内置类型关键字。
 */
export function assertValidTypeDeclarationName(
  ts: typeof Ts,
  symBefore: Ts.Symbol | undefined,
  beforeNode: Ts.Identifier,
  newName: string,
  reject: (reason: string) => never,
): void {
  if (!TS_RESERVED_TYPE_NAMES.has(newName)) return;
  const parentIsNamedTypeDecl =
    isTypeSpaceDeclaration(ts, beforeNode.parent) &&
    (beforeNode.parent as { name?: Ts.Node }).name === beforeNode;
  const symbolHasTypeDecl = Boolean(
    symBefore?.declarations?.some((decl) => isTypeSpaceDeclaration(ts, decl)),
  );
  if (parentIsNamedTypeDecl || symbolHasTypeDecl) {
    reject(`Cannot rename type declaration to built-in type "${newName}".`);
  }
}

function resolveBindingPropertySymbol(
  ts: typeof Ts,
  checker: Ts.TypeChecker,
  bindingEl: Ts.BindingElement,
  propName: string,
): Ts.Symbol | undefined {
  if (!ts.isObjectBindingPattern(bindingEl.parent)) return undefined;
  const rawType = checker.getTypeAtLocation(bindingEl.parent);
  return (
    checker.getPropertyOfType(rawType, propName) ??
    checker.getPropertyOfType(checker.getNonNullableType(rawType), propName)
  );
}

/**
 * 根因：对象解构简写 `{ value }: Options` 在属性重命名为 `count` 时展开为 `{ count: value }: Options`，
 * 旧逻辑在修改前取到局部参数符号 `value`、修改后在 `propertyName` 上取到属性符号 `Options.count`，导致误判为变量遮蔽。
 * 修复依据：对对象解构、对象字面量简写及导入/导出说明符按实际改名角色（属性/外部导出符号 vs 局部绑定符号）对称解析前后符号。
 */
export function resolveRenamedOccurrenceSymbols(
  ts: typeof Ts,
  checkerBefore: Ts.TypeChecker,
  checkerAfter: Ts.TypeChecker,
  beforeNode: Ts.Identifier,
  afterNode: Ts.Identifier,
): { symBefore: Ts.Symbol | undefined; symAfter: Ts.Symbol | undefined } {
  // 1. 对象解构绑定 `{ value }` <-> `{ count: value }` / `{ value: count }`
  if (
    ts.isBindingElement(beforeNode.parent) &&
    !beforeNode.parent.propertyName &&
    beforeNode.parent.name === beforeNode
  ) {
    const becamePropertyKey =
      ts.isBindingElement(afterNode.parent) && afterNode.parent.propertyName === afterNode;
    const symBefore = becamePropertyKey
      ? (resolveBindingPropertySymbol(ts, checkerBefore, beforeNode.parent, beforeNode.text) ??
        checkerBefore.getSymbolAtLocation(beforeNode))
      : checkerBefore.getSymbolAtLocation(beforeNode);
    return { symBefore, symAfter: checkerAfter.getSymbolAtLocation(afterNode) };
  }
  if (
    ts.isBindingElement(beforeNode.parent) &&
    beforeNode.parent.propertyName === beforeNode &&
    ts.isBindingElement(afterNode.parent) &&
    !afterNode.parent.propertyName &&
    afterNode.parent.name === afterNode
  ) {
    return {
      symBefore: checkerBefore.getSymbolAtLocation(beforeNode),
      symAfter:
        resolveBindingPropertySymbol(ts, checkerAfter, afterNode.parent, afterNode.text) ??
        checkerAfter.getSymbolAtLocation(afterNode),
    };
  }

  // 2. 对象字面量简写 `{ value }` <-> `{ count: value }` / `{ value: count }`
  if (ts.isShorthandPropertyAssignment(beforeNode.parent)) {
    const becamePropertyValue =
      ts.isPropertyAssignment(afterNode.parent) && afterNode.parent.initializer === afterNode;
    const symBefore = becamePropertyValue
      ? checkerBefore.getShorthandAssignmentValueSymbol(beforeNode.parent)
      : checkerBefore.getSymbolAtLocation(beforeNode);
    const symAfter = ts.isShorthandPropertyAssignment(afterNode.parent)
      ? (checkerAfter.getShorthandAssignmentValueSymbol(afterNode.parent) ??
        checkerAfter.getSymbolAtLocation(afterNode))
      : checkerAfter.getSymbolAtLocation(afterNode);
    return { symBefore, symAfter };
  }
  if (
    ts.isPropertyAssignment(beforeNode.parent) &&
    beforeNode.parent.initializer === beforeNode &&
    ts.isShorthandPropertyAssignment(afterNode.parent)
  ) {
    return {
      symBefore: checkerBefore.getSymbolAtLocation(beforeNode),
      symAfter:
        checkerAfter.getShorthandAssignmentValueSymbol(afterNode.parent) ??
        checkerAfter.getSymbolAtLocation(afterNode),
    };
  }

  // 3. ImportSpecifier / ExportSpecifier 简写展开与折叠
  if (
    ts.isImportSpecifier(beforeNode.parent) &&
    !beforeNode.parent.propertyName &&
    ts.isImportSpecifier(afterNode.parent) &&
    afterNode.parent.propertyName === afterNode
  ) {
    return {
      symBefore: resolveTargetSymbol(
        ts,
        checkerBefore,
        checkerBefore.getSymbolAtLocation(beforeNode),
      ),
      symAfter: resolveTargetSymbol(ts, checkerAfter, checkerAfter.getSymbolAtLocation(afterNode)),
    };
  }
  if (
    ts.isExportSpecifier(beforeNode.parent) &&
    !beforeNode.parent.propertyName &&
    ts.isExportSpecifier(afterNode.parent) &&
    afterNode.parent.propertyName === afterNode
  ) {
    return {
      symBefore:
        checkerBefore.getExportSpecifierLocalTargetSymbol(beforeNode.parent) ??
        checkerBefore.getSymbolAtLocation(beforeNode),
      symAfter:
        checkerAfter.getExportSpecifierLocalTargetSymbol(afterNode.parent) ??
        checkerAfter.getSymbolAtLocation(afterNode),
    };
  }

  return {
    symBefore: checkerBefore.getSymbolAtLocation(beforeNode),
    symAfter: checkerAfter.getSymbolAtLocation(afterNode),
  };
}

function hasStaticModifier(ts: typeof Ts, decl: Ts.Node): boolean {
  return Boolean(
    ts.canHaveModifiers(decl) &&
    ts.getModifiers(decl)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword),
  );
}

/**
 * 根因：子类成员 `Derived.other` 重命名为父类已有的 `calcValue`（或父类成员重命名为子类已有同名方法）时零类型错误，但静默改变运行时多态调用结果。
 * 修复依据：对类/接口成员重命名同时向上遍历父类与实现接口、向下遍历程序内派生类与子接口，存在非本次同步重命名的同名成员即拒绝。
 */
export function verifyClassAndInterfaceHierarchy(
  ts: typeof Ts,
  checkerBefore: Ts.TypeChecker,
  beforeProgram: Ts.Program,
  newName: string,
  renamedBeforeSymbols: ReadonlySet<Ts.Symbol>,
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

  const isPartOfRename = (prop: Ts.Symbol | undefined) =>
    Boolean(
      prop &&
      (renamedBeforeSymbols.has(prop) || prop.declarations?.some((decl) => renamedDecls.has(decl))),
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

  const collectAncestors = (start: HeritageContainer, staticOnlyExtends: boolean) => {
    const visited = new Set<HeritageContainer>();
    const visit = (cur: HeritageContainer) => {
      for (const clause of cur.heritageClauses ?? []) {
        if (staticOnlyExtends && clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
        for (const expr of clause.types) {
          const instType = checkerBefore.getTypeAtLocation(expr);
          const rawSym = instType.getSymbol() ?? checkerBefore.getSymbolAtLocation(expr.expression);
          const targetSym = resolveTargetSymbol(ts, checkerBefore, rawSym);
          for (const decl of targetSym?.declarations ?? []) {
            if ((ts.isClassLike(decl) || ts.isInterfaceDeclaration(decl)) && !visited.has(decl)) {
              visited.add(decl);
              visit(decl);
            }
          }
        }
      }
    };
    visit(start);
    return visited;
  };

  const allContainers: HeritageContainer[] = [];
  for (const sf of beforeProgram.getSourceFiles()) {
    const walk = (node: Ts.Node) => {
      if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) allContainers.push(node);
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }

  for (const { owner, isStatic } of targets) {
    const upReason = `Rename to "${newName}" overrides or collides with an existing or inherited member.`;
    checkContainerOwnOrInherited(owner, isStatic, upReason);
    for (const container of [owner, ...collectAncestors(owner, isStatic)]) {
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
      if (collectAncestors(sub, isStatic).has(owner)) {
        checkContainerOwnOrInherited(sub, isStatic, downReason);
      }
    }
  }
}
