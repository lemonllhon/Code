import {
  findPyMatchingClose,
  findPyTopLevel,
  isPyIdentName,
  PY_KEYWORDS,
  splitPyTopLevel,
  type PyToken,
} from "./rename-python-lexer.js";
import type { PyScope } from "./rename-python-scope.js";

export function createPythonExprScanner(params: {
  tokens: readonly PyToken[];
  makeScope: (kind: PyScope["kind"], parent?: PyScope) => PyScope;
  record: (tok: PyToken, scope: PyScope, lexical: boolean, isDef?: boolean) => void;
}) {
  const { tokens, makeScope, record } = params;

  const scanCallArgs = (from: number, to: number, scope: PyScope) => {
    for (const arg of splitPyTopLevel(tokens, from, to, ",")) {
      if (
        arg.to - arg.from >= 3 &&
        isPyIdentName(tokens[arg.from]) &&
        tokens[arg.from + 1]?.kind === "op" &&
        tokens[arg.from + 1]!.text === "="
      ) {
        record(tokens[arg.from]!, scope, false);
        scanExpr(arg.from + 2, arg.to, scope);
      } else scanExpr(arg.from, arg.to, scope);
    }
  };

  const parseParams = (from: number, to: number, fnScope: PyScope, outerScope: PyScope) => {
    for (const seg of splitPyTopLevel(tokens, from, to, ",")) {
      let idx = seg.from;
      while (idx < seg.to && tokens[idx]?.kind === "op" && /^[*/]{1,2}$/u.test(tokens[idx]!.text))
        idx++;
      if (idx >= seg.to) continue;
      if (isPyIdentName(tokens[idx])) record(tokens[idx++]!, fnScope, true, true);
      const eqIdx = findPyTopLevel(tokens, idx, seg.to, (t) => t.kind === "op" && t.text === "=");
      if (tokens[idx]?.kind === "op" && tokens[idx]!.text === ":")
        scanExpr(idx + 1, eqIdx >= 0 ? eqIdx : seg.to, outerScope);
      if (eqIdx >= 0) scanExpr(eqIdx + 1, seg.to, outerScope);
    }
  };

  const bindTarget = (from: number, to: number, scope: PyScope) => {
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
        bindTarget(s + 1, e - 1, scope);
      } else if (
        e - s === 1 &&
        isPyIdentName(tokens[s]) &&
        findPyTopLevel(tokens, s, e, (t) => t.kind === "op" && (t.text === "." || t.text === "[")) <
          0
      ) {
        record(tokens[s]!, scope, true, true);
      } else scanExpr(s, e, scope);
    }
  };

  const isCompHead = (t: PyToken, k: number) =>
    t.kind === "id" &&
    (t.text === "for" || t.text === "if" || (t.text === "async" && tokens[k + 1]?.text === "for"));

  const scanComprehension = (from: number, to: number, firstFor: number, outerScope: PyScope) => {
    const compScope = makeScope("comprehension", outerScope);
    scanExpr(from, firstFor, compScope);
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
        bindTarget(idx + 1, inIdx, compScope);
        scanExpr(inIdx + 1, end, firstIter ? outerScope : compScope);
        firstIter = false;
      } else if (tokens[idx]?.text === "if") scanExpr(idx + 1, end, compScope);
      idx = next >= 0 ? end : idx + 1;
    }
  };

  const scanExpr = (from: number, to: number, scope: PyScope) => {
    for (let i = from; i < to; i++) {
      const tok = tokens[i]!;
      if (tok.kind === "id" && tok.text === "lambda") {
        const colon = findPyTopLevel(tokens, i + 1, to, (t) => t.kind === "op" && t.text === ":");
        if (colon >= 0) {
          const lamScope = makeScope("function", scope);
          parseParams(i + 1, colon, lamScope, scope);
          scanExpr(colon + 1, to, lamScope);
          return;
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
        const firstFor = findPyTopLevel(
          tokens,
          i + 1,
          close,
          (t, k) =>
            t.kind === "id" &&
            (t.text === "for" || (t.text === "async" && tokens[k + 1]?.text === "for")),
        );
        if (firstFor >= 0) scanComprehension(i + 1, close, firstFor, scope);
        else if (isCall) scanCallArgs(i + 1, close, scope);
        else scanExpr(i + 1, close, scope);
        i = close;
        continue;
      }
      if (!isPyIdentName(tok)) continue;
      const prev = i > from ? tokens[i - 1] : undefined;
      const next = i + 1 < to ? tokens[i + 1] : undefined;
      if (prev?.kind === "op" && prev.text === ".") record(tok, scope, false);
      else if (next?.kind === "op" && next.text === ":=") {
        let target = scope;
        while (target.kind === "comprehension" && target.parent) target = target.parent;
        record(tok, target, true, true);
      } else record(tok, scope, true);
    }
  };

  return { scanCallArgs, parseParams, bindTarget, scanExpr };
}
