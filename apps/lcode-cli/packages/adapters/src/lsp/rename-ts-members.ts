import type * as Ts from "typescript";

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

export type RenameNameNode = Ts.Identifier | Ts.StringLiteral | Ts.NoSubstitutionTemplateLiteral;

/**
 * 判断字符串字面量是否处于具有运行时/类型语义的成员名、计算属性名或索引访问位。
 * 根因：此前把所有 StringLiteral 均当作普通文本跳过，放行了 `"other"()` / `["other"]()` / `"user"()` 覆写父类或 `Array.pop` 以及 `{"user": ...}` 改为 `{"__proto__": ...}`。
 */
export function isPropertyOrMemberNameString(
  ts: typeof Ts,
  node: Ts.StringLiteral | Ts.NoSubstitutionTemplateLiteral,
): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  if (ts.isComputedPropertyName(parent) && parent.expression === node) return true;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true;
  if (ts.isLiteralTypeNode(parent) && ts.isIndexedAccessTypeNode(parent.parent)) {
    return parent.parent.indexType === parent;
  }
  return false;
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
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        isPropertyOrMemberNameString(ts, node)
      ) {
        return;
      }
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
  beforeNode: RenameNameNode,
  newName: string,
  reject: (reason: string) => never,
): void {
  if (!TS_RESERVED_TYPE_NAMES.has(newName) || !ts.isIdentifier(beforeNode)) return;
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
export function resolveMemberNameSymbol(
  ts: typeof Ts,
  checker: Ts.TypeChecker,
  node: RenameNameNode,
): Ts.Symbol | undefined {
  if (ts.isIdentifier(node)) return checker.getSymbolAtLocation(node);
  const direct = checker.getSymbolAtLocation(node);
  if (direct) return direct;
  const parent = node.parent;
  if (ts.isComputedPropertyName(parent)) {
    const compSym = checker.getSymbolAtLocation(parent);
    if (compSym) return compSym;
    const ownerDecl = parent.parent as { symbol?: Ts.Symbol } | undefined;
    if (ownerDecl?.symbol) return ownerDecl.symbol;
  }
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) {
    const objType = checker.getTypeAtLocation(parent.expression);
    return (
      checker.getPropertyOfType(objType, node.text) ??
      checker.getPropertyOfType(checker.getNonNullableType(objType), node.text)
    );
  }
  if (
    parent &&
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent)) &&
    parent.name === node
  ) {
    return (parent as { symbol?: Ts.Symbol }).symbol;
  }
  return undefined;
}

export function resolveRenamedOccurrenceSymbols(
  ts: typeof Ts,
  checkerBefore: Ts.TypeChecker,
  checkerAfter: Ts.TypeChecker,
  beforeNode: RenameNameNode,
  afterNode: RenameNameNode,
): { symBefore: Ts.Symbol | undefined; symAfter: Ts.Symbol | undefined } {
  if (!ts.isIdentifier(beforeNode) || !ts.isIdentifier(afterNode)) {
    return {
      symBefore: resolveMemberNameSymbol(ts, checkerBefore, beforeNode),
      symAfter: resolveMemberNameSymbol(ts, checkerAfter, afterNode),
    };
  }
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

export function collectRenameNameNodes(ts: typeof Ts, sf: Ts.SourceFile): RenameNameNode[] {
  const out: RenameNameNode[] = [];
  const visit = (node: Ts.Node) => {
    if (ts.isIdentifier(node)) out.push(node);
    else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      isPropertyOrMemberNameString(ts, node)
    ) {
      out.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

export function matchesRenameSpan(
  ts: typeof Ts,
  sf: Ts.SourceFile,
  node: RenameNameNode,
  spanStart: number,
  spanEnd: number,
): boolean {
  const start = node.getStart(sf);
  const end = node.getEnd();
  if (ts.isIdentifier(node)) return start >= spanStart && end <= spanEnd;
  return spanStart >= start && spanEnd <= end && spanEnd > spanStart;
}
