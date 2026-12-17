import {
  findPyMatchingClose,
  findPyTopLevel,
  isPyIdentName,
  PY_KEYWORDS,
  splitPyTopLevel,
  type PyToken,
} from "./rename-python-lexer.js";

export interface PySymbol {
  readonly key: string;
}
export interface PyScope {
  readonly id: number;
  readonly kind: "module" | "class" | "function" | "comprehension";
  readonly parent?: PyScope;
  readonly enclosingClassName?: string;
  readonly defs: Set<string>;
  readonly defPositions: Map<string, number>;
  readonly globals: Set<string>;
  readonly globalDefs: Set<string>;
  readonly nonlocals: Set<string>;
  readonly compTargets: Set<string>;
  readonly symbols: Map<string, PySymbol>;
  needsClassCell?: boolean;
  hasWildcardImport?: boolean;
}
export interface PyIdent {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly canonName: string;
  readonly enclosingClassName?: string;
  readonly scope: PyScope;
  readonly lexical: boolean;
  readonly isDef: boolean;
  readonly isKwarg?: boolean;
  symbol?: PySymbol;
}
export interface PyCallInfo {
  readonly calleeTok?: PyToken;
  readonly calleeIsAttr: boolean;
  readonly scope: PyScope;
  readonly kwargs: ReadonlyArray<{ tok: PyToken; canonName: string }>;
}
export interface PyFuncInfo {
  readonly fnScope: PyScope;
  readonly nameTok: PyToken;
  readonly nameScope: PyScope;
  readonly paramStarts: ReadonlySet<number>;
}
export interface PyClassInfo {
  readonly classScope: PyScope;
  readonly classSymbolScope: PyScope;
  readonly className: string;
  readonly baseRefs: Array<{ tok: PyToken; scope: PyScope }>;
  readonly attrNames: Set<string>;
}
export interface PyScopeTree {
  readonly moduleScope: PyScope;
  readonly scopes: readonly PyScope[];
  readonly idents: readonly PyIdent[];
  readonly classes: readonly PyClassInfo[];
  readonly funcs: readonly PyFuncInfo[];
  readonly calls: readonly PyCallInfo[];
  readonly nonCodeRanges: readonly { start: number; end: number }[];
  readonly syntaxErrors: readonly string[];
}

const LAMBDA_STOP_OPS = new Set([
  ",",
  ";",
  ":",
  "=",
  ":=",
  "+=",
  "-=",
  "*=",
  "/=",
  "//=",
  "%=",
  "**=",
  "&=",
  "|=",
  "^=",
  "<<=",
  ">>=",
  "@=",
]);

export function canonPyName(raw: string, enclosingClassName?: string): string {
  const norm = raw.normalize("NFKC");
  if (!enclosingClassName) return norm;
  if (!norm.startsWith("__") || norm.endsWith("__")) return norm;
  const baseCls = enclosingClassName.normalize("NFKC").replace(/^_+/u, "");
  return baseCls.length > 0 ? `_${baseCls}${norm}` : norm;
}

export function createPythonExprScanner(params: {
  tokens: readonly PyToken[];
  makeScope: (kind: PyScope["kind"], parent?: PyScope) => PyScope;
  record: (
    tok: PyToken,
    scope: PyScope,
    lexical: boolean,
    isDef?: boolean,
    isKwarg?: boolean,
  ) => void;
  recordCall: (call: PyCallInfo) => void;
  recordError: (reason: string) => void;
}) {
  const { tokens, makeScope, record, recordCall, recordError } = params;

  const findLambdaBodyEnd = (from: number, to: number): number => {
    let depth = 0;
    for (let k = from; k < to; k++) {
      const t = tokens[k]!;
      if (t.kind === "op" && (t.text === "(" || t.text === "[" || t.text === "{")) {
        depth++;
      } else if (t.kind === "op" && (t.text === ")" || t.text === "]" || t.text === "}")) {
        if (depth === 0) return k;
        depth--;
      } else if (
        depth === 0 &&
        ((t.kind === "op" && LAMBDA_STOP_OPS.has(t.text)) ||
          (t.kind === "id" &&
            (t.text === "for" || (t.text === "async" && tokens[k + 1]?.text === "for"))))
      ) {
        return k;
      }
    }
    return to;
  };

  // 根因：此前仅将关键字标签记录为非词法标识符，未逐调用检测重复显式关键字与 **kw 参数冲突。
  // 修复依据：在单次调用内检查重复关键字报错，同时记录调用目标与关键字列表供形参改名复核。
  const scanCallArgs = (
    from: number,
    to: number,
    scope: PyScope,
    calleeTok?: PyToken,
    calleeIsAttr = false,
  ) => {
    const seenKwargs = new Set<string>();
    const kwargs: Array<{ tok: PyToken; canonName: string }> = [];
    for (const arg of splitPyTopLevel(tokens, from, to, ",")) {
      if (
        arg.to - arg.from >= 3 &&
        isPyIdentName(tokens[arg.from]) &&
        tokens[arg.from + 1]?.kind === "op" &&
        tokens[arg.from + 1]!.text === "="
      ) {
        const kwTok = tokens[arg.from]!;
        const canon = canonPyName(kwTok.text, scope.enclosingClassName);
        if (seenKwargs.has(canon)) {
          recordError(`SyntaxError: keyword argument repeated: "${kwTok.text}".`);
        } else {
          seenKwargs.add(canon);
        }
        kwargs.push({ tok: kwTok, canonName: canon });
        record(kwTok, scope, false, false, true);
        scanExpr(arg.from + 2, arg.to, scope);
      } else scanExpr(arg.from, arg.to, scope);
    }
    if (kwargs.length > 0) recordCall({ calleeTok, calleeIsAttr, scope, kwargs });
  };

  const parseParams = (
    from: number,
    to: number,
    fnScope: PyScope,
    outerScope: PyScope,
    paramStarts?: Set<number>,
  ) => {
    const seenParams = new Set<string>();
    for (const seg of splitPyTopLevel(tokens, from, to, ",")) {
      let idx = seg.from;
      while (idx < seg.to && tokens[idx]?.kind === "op" && /^[*/]{1,2}$/u.test(tokens[idx]!.text))
        idx++;
      if (idx >= seg.to) continue;
      if (isPyIdentName(tokens[idx])) {
        const pTok = tokens[idx++]!;
        const pCanon = canonPyName(pTok.text, fnScope.enclosingClassName);
        if (seenParams.has(pCanon)) {
          recordError(`SyntaxError: duplicate argument "${pTok.text}" in function definition.`);
        } else {
          seenParams.add(pCanon);
        }
        paramStarts?.add(pTok.start);
        record(pTok, fnScope, true, true);
      }
      const eqIdx = findPyTopLevel(tokens, idx, seg.to, (t) => t.kind === "op" && t.text === "=");
      if (tokens[idx]?.kind === "op" && tokens[idx]!.text === ":")
        scanExpr(idx + 1, eqIdx >= 0 ? eqIdx : seg.to, outerScope);
      if (eqIdx >= 0) scanExpr(eqIdx + 1, seg.to, outerScope);
    }
  };

  const bindTarget = (from: number, to: number, scope: PyScope, compTargetBucket?: Set<string>) => {
    for (const seg of splitPyTopLevel(tokens, from, to, ",")) {
      let s = seg.from;
      const e = seg.to;
      if (s < e && tokens[s]?.kind === "op" && tokens[s]!.text === "*") s++;
      if (s >= e) continue;
      if (
        tokens[s]?.kind === "op" &&
        (tokens[s]!.text === "(" || tokens[s]!.text === "[") &&
        findPyMatchingClose(tokens, s, e) === e - 1
      ) {
        bindTarget(s + 1, e - 1, scope, compTargetBucket);
      } else if (
        e - s === 1 &&
        isPyIdentName(tokens[s]) &&
        findPyTopLevel(tokens, s, e, (t) => t.kind === "op" && (t.text === "." || t.text === "[")) <
          0
      ) {
        record(tokens[s]!, scope, true, true);
        if (compTargetBucket) {
          compTargetBucket.add(canonPyName(tokens[s]!.text, scope.enclosingClassName));
        }
      } else scanExpr(s, e, scope);
    }
  };

  const isCompHead = (t: PyToken, k: number) =>
    t.kind === "id" &&
    (t.text === "for" || t.text === "if" || (t.text === "async" && tokens[k + 1]?.text === "for"));

  const scanComprehension = (from: number, to: number, firstFor: number, outerScope: PyScope) => {
    const compScope = makeScope("comprehension", outerScope);
    const clauses: Array<{ exprFrom: number; exprTo: number; scope: PyScope }> = [];
    let idx = firstFor;
    let firstIter = true;
    while (idx < to) {
      if (tokens[idx]?.text === "async" && tokens[idx + 1]?.text === "for") idx++;
      const next = findPyTopLevel(tokens, idx + 1, to, isCompHead);
      const end = next >= 0 ? next : to;
      if (tokens[idx]?.text === "for") {
        const inIdx = findPyTopLevel(
          tokens,
          idx + 1,
          end,
          (t) => t.kind === "id" && t.text === "in",
        );
        if (inIdx < 0) break;
        bindTarget(idx + 1, inIdx, compScope, compScope.compTargets);
        clauses.push({
          exprFrom: inIdx + 1,
          exprTo: end,
          scope: firstIter ? outerScope : compScope,
        });
        firstIter = false;
      } else if (tokens[idx]?.text === "if") {
        clauses.push({ exprFrom: idx + 1, exprTo: end, scope: compScope });
      }
      idx = next >= 0 ? end : idx + 1;
    }
    // 根因：此前先扫描元素表达式再绑定 `for` 迭代目标，导致 `(user := n)` 无法感知推导式变量 `n` 并在改名为 `n` 后生成 `SyntaxError`。
    // 修复依据：先收集所有推导式 `for` 迭代目标，再依次扫描元素表达式与子句条件，确保海象运算符重绑定检查完整生效。
    scanExpr(from, firstFor, compScope);
    for (const clause of clauses) {
      scanExpr(clause.exprFrom, clause.exprTo, clause.scope);
    }
  };

  const scanExpr = (from: number, to: number, scope: PyScope) => {
    for (let i = from; i < to; i++) {
      const tok = tokens[i]!;
      if (tok.kind === "id" && tok.text === "lambda") {
        const colon = findPyTopLevel(tokens, i + 1, to, (t) => t.kind === "op" && t.text === ":");
        if (colon >= 0) {
          // 根因：此前直接把列表剩余范围 `to` 传入 `lamScope` 并 `return`，导致 `[user, lambda value: value, value]` 后续元素误归入 lambda 作用域。
          // 修复依据：仅在 `,`、`;`、`=`、`for` 等 lambda 体终结边界内以 `lamScope` 扫描，随后回到外层作用域继续扫描后续同级表达式。
          const lambdaEnd = findLambdaBodyEnd(colon + 1, to);
          const lamScope = makeScope("function", scope);
          parseParams(i + 1, colon, lamScope, scope);
          scanExpr(colon + 1, lambdaEnd, lamScope);
          i = lambdaEnd - 1;
          continue;
        }
      }
      if (tok.kind === "op" && (tok.text === "(" || tok.text === "[" || tok.text === "{")) {
        const close = findPyMatchingClose(tokens, i, to);
        const prev = i > from ? tokens[i - 1] : undefined;
        const isCall =
          tok.text === "(" &&
          Boolean(
            prev &&
            (prev.kind === "id" || prev.kind === "lit" || /^[)\]}]$/u.test(prev.text)) &&
            !(prev.kind === "id" && PY_KEYWORDS.has(prev.text)),
          );
        if (isCall && prev?.text === "super" && i + 1 === close) {
          scope.needsClassCell = true;
        }
        const firstFor = findPyTopLevel(
          tokens,
          i + 1,
          close,
          (t, k) =>
            t.kind === "id" &&
            (t.text === "for" || (t.text === "async" && tokens[k + 1]?.text === "for")),
        );
        if (firstFor >= 0) scanComprehension(i + 1, close, firstFor, scope);
        else if (isCall) {
          const calleeTok = prev?.kind === "id" ? prev : undefined;
          const calleeIsAttr = Boolean(
            i >= 2 && tokens[i - 2]?.kind === "op" && tokens[i - 2]!.text === ".",
          );
          scanCallArgs(i + 1, close, scope, calleeTok, calleeIsAttr);
        } else scanExpr(i + 1, close, scope);
        i = close;
        continue;
      }
      if (!isPyIdentName(tok)) continue;
      const prev = i > from ? tokens[i - 1] : undefined;
      const next = i + 1 < to ? tokens[i + 1] : undefined;
      if (prev?.kind === "op" && prev.text === ".") {
        record(tok, scope, false);
      } else if (next?.kind === "op" && next.text === ":=") {
        const canon = canonPyName(tok.text, scope.enclosingClassName);
        let target = scope;
        while (target.kind === "comprehension") {
          if (target.compTargets.has(canon)) {
            recordError(
              `Assignment expression cannot rebind comprehension iteration variable "${tok.text}".`,
            );
          }
          if (!target.parent) break;
          target = target.parent;
        }
        if (scope.kind === "comprehension" && target.kind === "class") {
          recordError(
            "Assignment expression within a comprehension cannot be used in a class body.",
          );
        }
        record(tok, target, true, true);
      } else {
        if (tok.text === "__class__") scope.needsClassCell = true;
        record(tok, scope, true);
      }
    }
  };

  return { scanCallArgs, parseParams, bindTarget, scanExpr };
}
