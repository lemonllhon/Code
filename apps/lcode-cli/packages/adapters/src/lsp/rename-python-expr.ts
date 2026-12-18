import {
  extractKnownPyDictKeys,
  extractPyCalleeChain,
  findPyLambdaBodyEnd,
  type PyImportBindingSpec,
  type PyParamInfo,
  type PyParamKind,
} from "./rename-python-helpers.js";
import {
  findPyMatchingClose,
  findPyTopLevel,
  isPyIdentName,
  PY_KEYWORDS,
  splitPyTopLevel,
  type PyToken,
} from "./rename-python-lexer.js";

export type { PyParamInfo, PyParamKind };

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
  readonly knownDictVars: Map<string, Set<string>>;
  readonly aliases: Map<string, string>;
  needsClassCell?: boolean;
  hasWildcardImport?: boolean;
}
export interface PyImportBinding extends PyImportBindingSpec {
  readonly scope: PyScope;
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
  readonly calleeChain: readonly string[];
  readonly calleeBaseTok?: PyToken;
  readonly scope: PyScope;
  readonly kwargs: ReadonlyArray<{ tok: PyToken; canonName: string }>;
  readonly unpackedKwargKeys: readonly string[];
}
export interface PyFuncInfo {
  readonly fnScope: PyScope;
  readonly nameTok: PyToken;
  readonly nameScope: PyScope;
  readonly paramStarts: ReadonlySet<number>;
  readonly params: readonly PyParamInfo[];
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
  readonly imports: readonly PyImportBinding[];
  readonly nonCodeRanges: readonly { start: number; end: number }[];
  readonly syntaxErrors: readonly string[];
}

export function canonPyName(raw: string, enclosingClassName?: string): string {
  const norm = raw.normalize("NFKC");
  if (!enclosingClassName) return norm;
  if (!norm.startsWith("__") || norm.endsWith("__")) return norm;
  const baseCls = enclosingClassName.normalize("NFKC").replace(/^_+/u, "");
  return baseCls.length > 0 ? `_${baseCls}${norm}` : norm;
}

export function lookupKnownPyDictVar(
  scope: PyScope,
  name: string,
): ReadonlySet<string> | undefined {
  const canon = canonPyName(name, scope.enclosingClassName);
  for (let cur: PyScope | undefined = scope; cur; cur = cur.parent) {
    const hit = cur.knownDictVars.get(canon);
    if (hit) return hit;
    if (cur.defs.has(canon)) return undefined;
  }
  return undefined;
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

  // 根因：此前仅把显式 `k=v` 登记为调用关键字，遗漏 `**{"tax": 2}` / `**dict(tax=2)` 等已知键字典展开；
  // 且未记录调用接收者链（如 `billing.total(...)`），无法跨文件关联调用目标。
  // 修复依据：同时收集显式关键字、已知键字典展开与调用链，供跨文件形参冲突检查与仅限位置形参编辑裁剪复用。
  const scanCallArgs = (
    from: number,
    to: number,
    scope: PyScope,
    calleeTok?: PyToken,
    calleeIsAttr = false,
    calleeChain: readonly string[] = [],
    calleeBaseTok?: PyToken,
  ) => {
    const seenKwargs = new Set<string>();
    const kwargs: Array<{ tok: PyToken; canonName: string }> = [];
    const unpackedKwargKeys = new Set<string>();
    for (const arg of splitPyTopLevel(tokens, from, to, ",")) {
      if (arg.from >= arg.to) continue;
      if (tokens[arg.from]?.kind === "op" && tokens[arg.from]!.text === "**") {
        for (const k of extractKnownPyDictKeys(tokens, arg.from + 1, arg.to, (name) =>
          lookupKnownPyDictVar(scope, name),
        )) {
          unpackedKwargKeys.add(k);
        }
        scanExpr(arg.from + 1, arg.to, scope);
      } else if (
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
    if (kwargs.length > 0 || unpackedKwargKeys.size > 0) {
      recordCall({
        calleeTok,
        calleeIsAttr,
        calleeChain,
        calleeBaseTok,
        scope,
        kwargs,
        unpackedKwargKeys: [...unpackedKwargKeys],
      });
    }
  };

  // 根因：此前 parseParams 跳过 `/` 与 `*` 后未记录形参种类，导致无法区分仅限位置形参（`/` 之前）与可按关键字传入形参。
  // 修复依据：按 PEP 570 / PEP 3102 精确记录每个形参的 positional_only / positional_or_keyword / keyword_only / var_* 种类。
  const parseParams = (
    from: number,
    to: number,
    fnScope: PyScope,
    outerScope: PyScope,
    paramStarts?: Set<number>,
    paramList?: PyParamInfo[],
  ) => {
    const segments = splitPyTopLevel(tokens, from, to, ",");
    const slashIdx = segments.findIndex(
      (seg) =>
        seg.to - seg.from === 1 &&
        tokens[seg.from]?.kind === "op" &&
        tokens[seg.from]!.text === "/",
    );
    const starIdx = segments.findIndex(
      (seg) =>
        seg.from < seg.to && tokens[seg.from]?.kind === "op" && tokens[seg.from]!.text === "*",
    );
    const seenParams = new Set<string>();
    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
      const seg = segments[segIdx]!;
      let idx = seg.from;
      let starOp = "";
      while (idx < seg.to && tokens[idx]?.kind === "op" && /^[*/]{1,2}$/u.test(tokens[idx]!.text)) {
        starOp = tokens[idx]!.text;
        idx++;
      }
      if (idx >= seg.to) continue;
      if (isPyIdentName(tokens[idx])) {
        const pTok = tokens[idx++]!;
        const pCanon = canonPyName(pTok.text, fnScope.enclosingClassName);
        if (seenParams.has(pCanon)) {
          recordError(`SyntaxError: duplicate argument "${pTok.text}" in function definition.`);
        } else {
          seenParams.add(pCanon);
        }
        const kind: PyParamKind =
          starOp === "**"
            ? "var_keyword"
            : starOp === "*"
              ? "var_positional"
              : slashIdx >= 0 && segIdx < slashIdx
                ? "positional_only"
                : starIdx >= 0 && segIdx > starIdx
                  ? "keyword_only"
                  : "positional_or_keyword";
        paramStarts?.add(pTok.start);
        paramList?.push({
          start: pTok.start,
          end: pTok.end,
          name: pTok.text,
          canonName: pCanon,
          kind,
        });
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
          const lambdaEnd = findPyLambdaBodyEnd(tokens, colon + 1, to);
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
          const { calleeTok, calleeIsAttr, calleeChain, calleeBaseTok } = extractPyCalleeChain(
            tokens,
            i,
          );
          scanCallArgs(i + 1, close, scope, calleeTok, calleeIsAttr, calleeChain, calleeBaseTok);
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
