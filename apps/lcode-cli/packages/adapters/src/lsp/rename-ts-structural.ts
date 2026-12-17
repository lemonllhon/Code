import type * as Ts from "typescript";
import type { RenamedSpan } from "./rename-ts-host.js";
import { resolveTargetSymbol } from "./rename-ts-members.js";

// 结构类型重命名可能引入的跨调用点/赋值/实现类型不兼容诊断码（不含声明冲突码，声明冲突已由上层独立校验）。
const STRUCTURAL_DIAG_CODES = new Set([
  2322, // Type X is not assignable to type Y
  2339, // Property X does not exist on type Y
  2345, // Argument of type X is not assignable to parameter of type Y
  2353, // Object literal may only specify known properties
  2416, // Property X in type Y is not assignable to the same property in base type Z
  2420, // Class X incorrectly implements interface Y
  2430, // Interface X incorrectly extends interface Y
  2551, // Property X does not exist on type Y. Did you mean Z?
  2559, // Type X has no properties in common with type Y
  2739, // Type X is missing the following properties from type Y
  2740, // Type X is missing the following properties from type Y
  2741, // Property X is missing in type Y but required in type Z
]);

function countStructuralDiagnostics(program: Ts.Program, sf: Ts.SourceFile | undefined): number {
  if (!sf) return 0;
  return program.getSemanticDiagnostics(sf).filter((d) => STRUCTURAL_DIAG_CODES.has(d.code)).length;
}

function isMemberDeclaration(ts: typeof Ts, decl: Ts.Declaration): boolean {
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

function mapBeforeOffsetToAfter(beforeOffset: number, spans: readonly RenamedSpan[]): number {
  let delta = 0;
  for (const span of spans) {
    if (beforeOffset < span.beforeStart) break;
    if (beforeOffset < span.beforeEnd) return span.afterStart;
    delta += span.afterEnd - span.afterStart - (span.beforeEnd - span.beforeStart);
  }
  return beforeOffset + delta;
}

function findMatchingAfterExpr(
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

function unwrapExpectedTypes(ts: typeof Ts, type: Ts.Type): Ts.Type[] {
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

function findEnclosingFunctionLike(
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

function resolveParameterType(
  ts: typeof Ts,
  checker: Ts.TypeChecker,
  sig: Ts.Signature,
  index: number,
  callSite: Ts.Node,
): Ts.Type | undefined {
  const params = sig.getParameters();
  if (!params.length) return undefined;
  let param = params[index];
  if (!param) {
    const last = params[params.length - 1];
    const decl = last?.valueDeclaration;
    if (decl && ts.isParameter(decl) && decl.dotDotDotToken) {
      const restType = checker.getTypeOfSymbolAtLocation(last, callSite);
      return checker.getIndexTypeOfType(restType, ts.IndexKind.Number);
    }
    return undefined;
  }
  const decl = param.valueDeclaration;
  if (decl && ts.isParameter(decl) && decl.dotDotDotToken) {
    const restType = checker.getTypeOfSymbolAtLocation(param, callSite);
    return checker.getIndexTypeOfType(restType, ts.IndexKind.Number);
  }
  return checker.getTypeOfSymbolAtLocation(param, callSite);
}

/**
 * 根因：TypeScript 结构类型下，重命名接口/类型属性时未显式标注类型的实参对象不会被 `tsserver` 同步改名；
 * 若对象恰好已有目标同名字段（如 `{ user: 7, value: 3 }` 将 `Opt.user` 改为 `value`），改后诊断为零但运行取值静默切换。
 * 修复依据：
 * 1) 对比改名前后全工程结构类型诊断，拦截新增 TS2322/TS2345/TS2339/TS2741 等赋值与属性错误；
 * 2) 遍历实参、初始化、赋值、返回与类型断言流转点，确认未编辑对象在改名前后供应同一属性声明来源。
 */
export function verifyStructuralMemberRename(params: {
  ts: typeof Ts;
  beforeProgram: Ts.Program;
  afterProgram: Ts.Program;
  checkerBefore: Ts.TypeChecker;
  checkerAfter: Ts.TypeChecker;
  newName: string;
  renamedBeforeSymbols: ReadonlySet<Ts.Symbol>;
  renamedAfterSymbols: ReadonlySet<Ts.Symbol>;
  spansByVirtualPath: ReadonlyMap<string, readonly RenamedSpan[]>;
  reject: (reason: string) => never;
}): void {
  const {
    ts,
    beforeProgram,
    afterProgram,
    checkerBefore,
    checkerAfter,
    newName,
    renamedBeforeSymbols,
    renamedAfterSymbols,
    spansByVirtualPath,
    reject,
  } = params;

  const renamedDeclsBefore = new Set<Ts.Declaration>();
  const renamedDeclsAfter = new Set<Ts.Declaration>();
  const oldMemberNames = new Set<string>();
  for (const sym of renamedBeforeSymbols) {
    for (const decl of sym.declarations ?? []) {
      renamedDeclsBefore.add(decl);
      if (isMemberDeclaration(ts, decl)) oldMemberNames.add(sym.getName());
    }
  }
  for (const sym of renamedAfterSymbols) {
    for (const decl of sym.declarations ?? []) renamedDeclsAfter.add(decl);
  }
  if (!oldMemberNames.size) return;

  for (const afterSf of afterProgram.getSourceFiles()) {
    if (afterSf.isDeclarationFile || afterProgram.isSourceFileDefaultLibrary(afterSf)) continue;
    const beforeSf = beforeProgram.getSourceFile(afterSf.fileName);
    if (
      countStructuralDiagnostics(afterProgram, afterSf) >
      countStructuralDiagnostics(beforeProgram, beforeSf)
    ) {
      reject(`Rename to "${newName}" introduces structural type or property compatibility errors.`);
    }
  }

  const isSymRenamedBefore = (sym: Ts.Symbol | undefined): boolean => {
    if (!sym) return false;
    const target = resolveTargetSymbol(ts, checkerBefore, sym);
    if (renamedBeforeSymbols.has(sym) || (target && renamedBeforeSymbols.has(target))) return true;
    return Boolean(
      sym.declarations?.some((decl) => {
        if (renamedDeclsBefore.has(decl)) return true;
        const sf = decl.getSourceFile();
        const spans = spansByVirtualPath.get(sf.fileName);
        if (!spans) return false;
        const s = decl.getStart(sf);
        const e = decl.getEnd();
        return spans.some((sp) => sp.beforeStart >= s && sp.beforeEnd <= e);
      }),
    );
  };

  const isSymRenamedAfter = (sym: Ts.Symbol | undefined): boolean => {
    if (!sym) return false;
    const target = resolveTargetSymbol(ts, checkerAfter, sym);
    if (renamedAfterSymbols.has(sym) || (target && renamedAfterSymbols.has(target))) return true;
    return Boolean(sym.declarations?.some((decl) => renamedDeclsAfter.has(decl)));
  };

  const matchingRenamedOldName = (expectedType: Ts.Type | undefined): string | undefined => {
    if (!expectedType) return undefined;
    for (const constituent of unwrapExpectedTypes(ts, expectedType)) {
      for (const oldName of oldMemberNames) {
        const prop = checkerBefore.getPropertyOfType(constituent, oldName);
        if (prop && isSymRenamedBefore(prop)) return oldName;
      }
    }
    return undefined;
  };

  for (const beforeSf of beforeProgram.getSourceFiles()) {
    if (beforeSf.isDeclarationFile || beforeProgram.isSourceFileDefaultLibrary(beforeSf)) continue;
    const afterSf = afterProgram.getSourceFile(beforeSf.fileName);
    if (!afterSf) continue;
    const spans = spansByVirtualPath.get(beforeSf.fileName) ?? [];

    const checkFlow = (beforeExpr: Ts.Expression, expectedType: Ts.Type | undefined) => {
      const oldName = matchingRenamedOldName(expectedType);
      if (!oldName) return;
      const sourceTypeBefore = checkerBefore.getTypeAtLocation(beforeExpr);
      if (sourceTypeBefore.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) {
        return;
      }
      const propBefore = checkerBefore.getPropertyOfType(sourceTypeBefore, oldName);
      if (propBefore && isSymRenamedBefore(propBefore)) return;

      const afterStart = mapBeforeOffsetToAfter(beforeExpr.getStart(beforeSf), spans);
      const afterExpr = findMatchingAfterExpr(ts, afterSf, afterStart, beforeExpr.kind);
      const sourceTypeAfter = afterExpr ? checkerAfter.getTypeAtLocation(afterExpr) : undefined;
      const propAfter = sourceTypeAfter
        ? checkerAfter.getPropertyOfType(sourceTypeAfter, newName)
        : undefined;

      if (propBefore && !isSymRenamedBefore(propBefore)) {
        reject(
          `Rename to "${newName}" breaks or silently redirects structural property "${oldName}" on an unannotated value.`,
        );
      }
      if (!propBefore && propAfter && !isSymRenamedAfter(propAfter)) {
        reject(
          `Rename to "${newName}" silently binds optional structural property "${oldName}" to an existing "${newName}" property.`,
        );
      }
    };

    const visit = (node: Ts.Node) => {
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length) {
        const sig = checkerBefore.getResolvedSignature(node);
        if (sig) {
          for (let i = 0; i < node.arguments.length; i++) {
            const arg = node.arguments[i]!;
            if (ts.isSpreadElement(arg)) continue;
            checkFlow(arg, resolveParameterType(ts, checkerBefore, sig, i, node));
          }
        }
      } else if (ts.isVariableDeclaration(node) && node.type && node.initializer) {
        checkFlow(node.initializer, checkerBefore.getTypeFromTypeNode(node.type));
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        checkFlow(node.right, checkerBefore.getTypeAtLocation(node.left));
      } else if (ts.isReturnStatement(node) && node.expression) {
        const fn = findEnclosingFunctionLike(ts, node);
        const sig = fn ? checkerBefore.getSignatureFromDeclaration(fn) : undefined;
        if (sig) checkFlow(node.expression, sig.getReturnType());
      } else if (ts.isArrowFunction(node) && !ts.isBlock(node.body) && node.type) {
        const sig = checkerBefore.getSignatureFromDeclaration(node);
        if (sig) checkFlow(node.body, sig.getReturnType());
      } else if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
        checkFlow(node.expression, checkerBefore.getTypeFromTypeNode(node.type));
      }
      ts.forEachChild(node, visit);
    };
    visit(beforeSf);
  }
}
