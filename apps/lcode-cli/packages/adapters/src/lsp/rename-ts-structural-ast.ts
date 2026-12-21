import type * as Ts from "typescript";
import type { RenamedSpan } from "./rename-ts-host.js";

// 结构类型重命名可能引入的跨调用点/赋值/实现类型不兼容诊断码（不含声明冲突码，声明冲突已由上层独立校验）。
const STRUCTURAL_DIAG_CODES = new Set([
  2322, 2339, 2345, 2353, 2416, 2420, 2430, 2551, 2559, 2739, 2740, 2741,
]);

export function countStructuralDiagnostics(
  program: Ts.Program,
  sf: Ts.SourceFile | undefined,
): number {
  if (!sf) return 0;
  return program.getSemanticDiagnostics(sf).filter((d) => STRUCTURAL_DIAG_CODES.has(d.code)).length;
}

export function isMemberDeclaration(ts: typeof Ts, decl: Ts.Declaration): boolean {
  return (
    ts.isTypeElement(decl) ||
    ts.isClassElement(decl) ||
    ts.isPropertyAssignment(decl) ||
    ts.isShorthandPropertyAssignment(decl) ||
    (ts.isParameter(decl) &&
      ts.isConstructorDeclaration(decl.parent) &&
      ts.isParameterPropertyDeclaration(decl, decl.parent))
  );
}

export function mapBeforeOffsetToAfter(
  beforeOffset: number,
  spans: readonly RenamedSpan[],
): number {
  let delta = 0;
  for (const span of spans) {
    if (beforeOffset < span.beforeStart) break;
    if (beforeOffset < span.beforeEnd) return span.afterStart;
    delta += span.afterEnd - span.afterStart - (span.beforeEnd - span.beforeStart);
  }
  return beforeOffset + delta;
}

export function findMatchingAfterExpr(
  ts: typeof Ts,
  afterSf: Ts.SourceFile,
  targetStart: number,
  kind: Ts.SyntaxKind,
): Ts.Expression | undefined {
  let hit: Ts.Expression | undefined;
  const visit = (node: Ts.Node) => {
    if (hit || targetStart < node.getFullStart() || targetStart > node.getEnd()) return;
    if (node.kind === kind && node.getStart(afterSf) === targetStart && ts.isExpression(node)) {
      hit = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(afterSf);
  return hit;
}

export function unwrapExpectedTypes(ts: typeof Ts, type: Ts.Type): Ts.Type[] {
  const out: Ts.Type[] = [];
  const visit = (t: Ts.Type, depth: number) => {
    if (depth > 4) return;
    if (t.isUnionOrIntersection()) {
      for (const sub of t.types) visit(sub, depth + 1);
    } else if (!(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void))) {
      out.push(t);
    }
  };
  visit(type, 0);
  return out;
}

export function findEnclosingFunctionLike(
  ts: typeof Ts,
  node: Ts.Node,
): Ts.SignatureDeclaration | undefined {
  for (let cur: Ts.Node | undefined = node.parent; cur; cur = cur.parent) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isGetAccessorDeclaration(cur)
    ) {
      return cur;
    }
  }
  return undefined;
}

export function parameterSlots(
  ts: typeof Ts,
  checker: Ts.TypeChecker,
  sig: Ts.Signature,
  callSite: Ts.Node,
) {
  const params = sig.getParameters();
  const last = params.at(-1);
  const decl = last?.valueDeclaration;
  const rest =
    last && decl && ts.isParameter(decl) && decl.dotDotDotToken
      ? checker.getTypeOfSymbolAtLocation(last, callSite)
      : undefined;
  const fixed = params.length - (rest ? 1 : 0);
  // 回调的剩余元组在语法上只有一个声明，实际可能提供多个参数。按元素计数，避免漏掉第二位以后的字段来源。
  const tuple = rest && checker.isTupleType(rest) ? (rest as Ts.TupleTypeReference) : undefined;
  const elements = tuple ? checker.getTypeArguments(tuple) : undefined;
  const length = fixed + (elements?.length ?? (rest ? 1 : 0));
  function at(index: number): Ts.Type | undefined {
    if (index < fixed) return checker.getTypeOfSymbolAtLocation(params[index]!, callSite);
    if (!rest) return undefined;
    if (tuple && elements) {
      const offset = index - fixed;
      if (offset < tuple.target.fixedLength) return elements[offset];
      if (!(tuple.target.combinedFlags & ts.ElementFlags.Variable)) return undefined;
      if (tuple.target.fixedLength === elements.length - 1) return elements.at(-1);
    }
    return checker.getIndexTypeOfType(rest, ts.IndexKind.Number);
  }
  return { length, at };
}

export function correspondingTypeArguments(source: Ts.Type, target: Ts.Type): boolean {
  // 可赋值的用户泛型不一定同序。只对同一声明及标准可变集合与其只读视图逐项配对。
  const from = source.symbol;
  const to = target.symbol;
  if (!from || !to) return false;
  if (from === to) return true;
  return ["Map", "Set", "Array"].includes(from.name) && to.name === "Readonly" + from.name;
}

export function getTypeReferenceArguments(
  ts: typeof Ts,
  checker: Ts.TypeChecker,
  type: Ts.Type,
): readonly Ts.Type[] {
  if (!(type.flags & ts.TypeFlags.Object)) return [];
  const obj = type as Ts.ObjectType;
  return obj.objectFlags & ts.ObjectFlags.Reference
    ? checker.getTypeArguments(obj as Ts.TypeReference)
    : [];
}

export function isIgnorableStructuralType(ts: typeof Ts, type: Ts.Type): boolean {
  const mask =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Never |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null |
    ts.TypeFlags.Void;
  return Boolean(type.flags & mask);
}

export function isUserDeclaredProperty(program: Ts.Program, prop: Ts.Symbol): boolean {
  return Boolean(
    prop.declarations?.some((decl) => !program.isSourceFileDefaultLibrary(decl.getSourceFile())),
  );
}
