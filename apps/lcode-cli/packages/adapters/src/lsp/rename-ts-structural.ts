import type * as Ts from "typescript";
import type { RenamedSpan } from "./rename-ts-host.js";
import { resolveTargetSymbol } from "./rename-ts-members.js";
import {
  correspondingTypeArguments,
  countStructuralDiagnostics,
  findEnclosingFunctionLike,
  findMatchingAfterExpr,
  getTypeReferenceArguments,
  isIgnorableStructuralType,
  isMemberDeclaration,
  isUserDeclaredProperty,
  mapBeforeOffsetToAfter,
  parameterSlots,
  unwrapExpectedTypes,
} from "./rename-ts-structural-ast.js";

/**
 * 根因：TypeScript 结构类型下，重命名接口/类型属性时未显式标注类型的实参对象或数组/容器元素不会被 `tsserver` 同步改名；
 * 若对象恰好已有目标同名字段（如 `const input = [{ qty: 7, total: 3 }]` 传入 `readonly Row[]` 后将 `Row.qty` 改为 `total`），
 * 改后诊断为零但运行取值静默切换。
 * 修复依据：
 * 1) 对比改名前后全工程结构类型诊断，拦截新增 TS2322/TS2345/TS2339/TS2741 等赋值与属性错误；
 * 2) 遍历实参、初始化、赋值、返回与类型断言流转点，并递归配对数组/元组/索引签名/嵌套属性/泛型容器/函数返回类型，
 *    确认未编辑值在改名前后供应同一属性声明来源。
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

  const isAssignableBefore = (
    checkerBefore as { isTypeAssignableTo?: (source: Ts.Type, target: Ts.Type) => boolean }
  ).isTypeAssignableTo;

  for (const beforeSf of beforeProgram.getSourceFiles()) {
    if (beforeSf.isDeclarationFile || beforeProgram.isSourceFileDefaultLibrary(beforeSf)) continue;
    const afterSf = afterProgram.getSourceFile(beforeSf.fileName);
    if (!afterSf) continue;
    const spans = spansByVirtualPath.get(beforeSf.fileName) ?? [];

    const checkFlow = (
      beforeExpr: Ts.Expression,
      expectedType: Ts.Type | undefined,
      spreadIndex?: number,
    ) => {
      if (!expectedType) return;
      const beforeType = checkerBefore.getTypeAtLocation(beforeExpr);
      const sourceTypeBefore =
        spreadIndex === undefined
          ? beforeType
          : getTypeReferenceArguments(ts, checkerBefore, beforeType)[spreadIndex];
      if (
        !sourceTypeBefore ||
        sourceTypeBefore === expectedType ||
        isIgnorableStructuralType(ts, sourceTypeBefore)
      )
        return;

      const afterStart = mapBeforeOffsetToAfter(beforeExpr.getStart(beforeSf), spans);
      const afterExpr = findMatchingAfterExpr(ts, afterSf, afterStart, beforeExpr.kind);
      let sourceTypeAfter = afterExpr ? checkerAfter.getTypeAtLocation(afterExpr) : undefined;
      if (spreadIndex !== undefined && sourceTypeAfter) {
        sourceTypeAfter = getTypeReferenceArguments(ts, checkerAfter, sourceTypeAfter)[spreadIndex];
      }
      const visited = new Map<Ts.Type, Set<Ts.Type>>();
      let budget = 4096;

      const checkPair = (
        srcBefore: Ts.Type,
        srcAfter: Ts.Type | undefined,
        exp: Ts.Type,
        depth: number,
      ): void => {
        if (srcBefore === exp) return;
        if (isIgnorableStructuralType(ts, srcBefore) || isIgnorableStructuralType(ts, exp)) return;
        let seenForSrc = visited.get(srcBefore);
        if (!seenForSrc) {
          seenForSrc = new Set();
          visited.set(srcBefore, seenForSrc);
        }
        if (seenForSrc.has(exp)) return;
        seenForSrc.add(exp);
        // 只为未验证的类型对计费。旧版超过六层或六十四个字段就跳过，可能放行改读别的字段的补丁。
        if (depth > 64 || --budget < 0) {
          reject(`Rename to "${newName}" exceeds the structural comparison budget.`);
        }

        const expParts = unwrapExpectedTypes(ts, exp);
        const srcBeforeParts = unwrapExpectedTypes(ts, srcBefore);
        const srcAfterParts = srcAfter ? unwrapExpectedTypes(ts, srcAfter) : [];
        if (expParts.length > 1 || srcBeforeParts.length > 1) {
          for (const sb of srcBeforeParts) {
            const sa =
              srcBeforeParts.length === 1 && srcAfterParts.length === 1
                ? srcAfterParts[0]
                : srcAfter;
            for (const ep of expParts) {
              if (
                expParts.length > 1 &&
                isAssignableBefore &&
                !isAssignableBefore.call(checkerBefore, sb, ep)
              ) {
                continue;
              }
              checkPair(sb, sa, ep, depth + 1);
            }
          }
          return;
        }

        const sb = srcBeforeParts[0];
        const ep = expParts[0];
        if (!sb || !ep) return;
        const sa = srcAfterParts[0] ?? srcAfter;

        for (const oldName of oldMemberNames) {
          const expProp = checkerBefore.getPropertyOfType(ep, oldName);
          if (!expProp || !isSymRenamedBefore(expProp)) continue;
          const propBefore = checkerBefore.getPropertyOfType(sb, oldName);
          if (propBefore && isSymRenamedBefore(propBefore)) continue;
          const propAfter = sa ? checkerAfter.getPropertyOfType(sa, newName) : undefined;
          if (propBefore && !isSymRenamedBefore(propBefore)) {
            reject(
              `Rename to "${newName}" breaks or silently redirects structural property "${oldName}" on an unannotated value.`,
            );
          }
          if (
            !propBefore &&
            (propAfter
              ? !isSymRenamedAfter(propAfter)
              : !sa && checkerBefore.getPropertyOfType(sb, newName))
          ) {
            reject(
              `Rename to "${newName}" silently binds optional structural property "${oldName}" to an existing "${newName}" property.`,
            );
          }
        }

        if (checkerBefore.isTupleType(ep)) {
          const expArgs = getTypeReferenceArguments(ts, checkerBefore, ep);
          const sbArgs = checkerBefore.isTupleType(sb)
            ? getTypeReferenceArguments(ts, checkerBefore, sb)
            : undefined;
          const saArgs =
            sa && checkerAfter.isTupleType(sa)
              ? getTypeReferenceArguments(ts, checkerAfter, sa)
              : undefined;
          const sbNum = sbArgs
            ? undefined
            : checkerBefore.getIndexTypeOfType(sb, ts.IndexKind.Number);
          const saNum =
            saArgs || !sa ? undefined : checkerAfter.getIndexTypeOfType(sa, ts.IndexKind.Number);
          for (let k = 0; k < expArgs.length; k++) {
            const nextSb = sbArgs ? sbArgs[k] : sbNum;
            if (nextSb && expArgs[k])
              checkPair(nextSb, saArgs ? saArgs[k] : saNum, expArgs[k]!, depth + 1);
          }
        } else {
          const expNum = checkerBefore.getIndexTypeOfType(ep, ts.IndexKind.Number);
          const sbNum = expNum
            ? checkerBefore.getIndexTypeOfType(sb, ts.IndexKind.Number)
            : undefined;
          if (expNum && sbNum) {
            checkPair(
              sbNum,
              sa ? checkerAfter.getIndexTypeOfType(sa, ts.IndexKind.Number) : undefined,
              expNum,
              depth + 1,
            );
          }
        }

        const afterPropType = (saType: Ts.Type | undefined, name: string): Ts.Type | undefined => {
          const prop = saType ? checkerAfter.getPropertyOfType(saType, name) : undefined;
          return prop && afterExpr
            ? checkerAfter.getTypeOfSymbolAtLocation(prop, afterExpr)
            : undefined;
        };

        const expStr = checkerBefore.getIndexTypeOfType(ep, ts.IndexKind.String);
        if (expStr) {
          const sbStr = checkerBefore.getIndexTypeOfType(sb, ts.IndexKind.String);
          if (sbStr) {
            checkPair(
              sbStr,
              sa ? checkerAfter.getIndexTypeOfType(sa, ts.IndexKind.String) : undefined,
              expStr,
              depth + 1,
            );
          }
          for (const sbProp of checkerBefore.getPropertiesOfType(sb)) {
            if (!isUserDeclaredProperty(beforeProgram, sbProp)) continue;
            checkPair(
              checkerBefore.getTypeOfSymbolAtLocation(sbProp, beforeExpr),
              afterPropType(sa, sbProp.name),
              expStr,
              depth + 1,
            );
          }
        }

        const expRefArgs = getTypeReferenceArguments(ts, checkerBefore, ep);
        const sbRefArgs = expRefArgs.length ? getTypeReferenceArguments(ts, checkerBefore, sb) : [];
        if (
          expRefArgs.length > 0 &&
          sbRefArgs.length === expRefArgs.length &&
          correspondingTypeArguments(sb, ep)
        ) {
          const saRefArgs = sa ? getTypeReferenceArguments(ts, checkerAfter, sa) : [];
          for (let k = 0; k < expRefArgs.length; k++)
            checkPair(sbRefArgs[k]!, saRefArgs[k], expRefArgs[k]!, depth + 1);
        }

        for (const epProp of checkerBefore.getPropertiesOfType(ep)) {
          if (oldMemberNames.has(epProp.name) || !isUserDeclaredProperty(beforeProgram, epProp))
            continue;
          const sbProp = checkerBefore.getPropertyOfType(sb, epProp.name);
          if (!sbProp) continue;
          checkPair(
            checkerBefore.getTypeOfSymbolAtLocation(sbProp, beforeExpr),
            afterPropType(sa, epProp.name),
            checkerBefore.getTypeOfSymbolAtLocation(epProp, beforeExpr),
            depth + 1,
          );
        }

        const expSigs = checkerBefore.getSignaturesOfType(ep, ts.SignatureKind.Call);
        const sbSigs =
          expSigs.length === 1 ? checkerBefore.getSignaturesOfType(sb, ts.SignatureKind.Call) : [];
        if (expSigs.length === 1 && sbSigs.length === 1) {
          const saSigs = sa ? checkerAfter.getSignaturesOfType(sa, ts.SignatureKind.Call) : [];
          const expSig = expSigs[0]!;
          const sbSig = sbSigs[0]!;
          // 回调入参是逆变流：期望签名形参提供的数据流入被传入函数签名的形参。
          // 此前只配对返回类型，导致 `rows.map(read)` 中未标注的 rows 元素与 read 的 Row 形参失配。
          const inputs = parameterSlots(ts, checkerBefore, expSig, beforeExpr);
          const callback = parameterSlots(ts, checkerBefore, sbSig, beforeExpr);
          const count = Math.max(inputs.length, callback.length);
          for (let i = 0; i < count; i++) {
            const supplied = inputs.at(i);
            const consumed = callback.at(i);
            if (supplied && consumed) checkPair(supplied, undefined, consumed, depth + 1);
          }
          checkPair(
            sbSig.getReturnType(),
            saSigs[0]?.getReturnType(),
            expSig.getReturnType(),
            depth + 1,
          );
        }
      };

      checkPair(sourceTypeBefore, sourceTypeAfter, expectedType, 0);
    };

    const visit = (node: Ts.Node) => {
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments?.length) {
        const sig = checkerBefore.getResolvedSignature(node);
        if (sig) {
          let index = 0;
          const slots = parameterSlots(ts, checkerBefore, sig, node);
          for (const arg of node.arguments) {
            if (ts.isSpreadElement(arg)) {
              const type = checkerBefore.getTypeAtLocation(arg.expression);
              if (checkerBefore.isTupleType(type)) {
                const elements = getTypeReferenceArguments(ts, checkerBefore, type);
                for (let i = 0; i < elements.length; i++)
                  checkFlow(arg.expression, slots.at(index++), i);
                continue;
              }
            }
            // 非元组展开时，TS 对 ...expr 本身给出迭代产生的元素类型。取 expr 的数字索引会漏掉 Set 等可迭代对象。
            checkFlow(arg, slots.at(index++));
          }
        }
      } else if (ts.isParameter(node) && node.type && node.initializer) {
        // 默认参数 `r: Row = fallback` 的初始化对象也是结构来源，必须纳入检查。
        checkFlow(node.initializer, checkerBefore.getTypeFromTypeNode(node.type));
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
