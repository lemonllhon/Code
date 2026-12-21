import {
  canonPyName,
  createPythonExprScanner,
  lookupKnownPyDictVar,
  type PyCallInfo,
  type PyClassInfo,
  type PyFuncInfo,
  type PyIdent,
  type PyImportBinding,
  type PyParamInfo,
  type PyScope,
  type PyScopeTree,
  type PySymbol,
} from "./rename-python-expr.js";
import {
  captureAliasName,
  extractConstructorCallName,
  extractPyCallee,
} from "./rename-python-callee.js";
import {
  extractKnownPyDictKeys,
  parsePyImportStatement,
  scanPyCasePattern,
} from "./rename-python-helpers.js";
import {
  findPyMatchingClose,
  findPyTopLevel,
  isPyIdentName,
  PY_KEYWORDS,
  splitPyTopLevel,
  tokenizePython,
  type PyToken,
} from "./rename-python-lexer.js";

export type { PyClassInfo, PyIdent, PyScope, PyScopeTree, PySymbol };

const AUG_ASSIGN_OPS: ReadonlySet<string> = new Set(
  "+= -= *= /= //= %= **= &= |= ^= <<= >>= @=".split(" "),
);
const COMPOUND_HEADS: ReadonlySet<string> = new Set(
  "for with if elif else while try except finally match case".split(" "),
);

export function buildPythonScopeTree(source: string): PyScopeTree {
  const { tokens, nonCodeRanges, hasSyntaxAnomaly } = tokenizePython(source);
  let nextScopeId = 1;
  const scopes: PyScope[] = [];
  const syntaxErrors: string[] = hasSyntaxAnomaly
    ? ["Unbalanced parentheses or unterminated string literal."]
    : [];
  const makeScope = (kind: PyScope["kind"], parent?: PyScope, className?: string): PyScope => {
    const created: PyScope = {
      id: nextScopeId++,
      kind,
      parent,
      enclosingClassName: kind === "class" ? className : parent?.enclosingClassName,
      defs: new Set(),
      defPositions: new Map(),
      globals: new Set(),
      globalDefs: new Set(),
      nonlocals: new Set(),
      compTargets: new Set(),
      symbols: new Map(),
      knownDictVars: new Map(),
      aliases: new Map(),
      instanceTypes: new Map(),
    };
    scopes.push(created);
    return created;
  };
  const moduleScope = makeScope("module");
  const idents: PyIdent[] = [];
  const classes: PyClassInfo[] = [];
  const funcs: PyFuncInfo[] = [];
  const calls: PyCallInfo[] = [];
  const imports: PyImportBinding[] = [];
  const classInfoByScope = new Map<PyScope, PyClassInfo>();

  const findEnclosingClassInfo = (scope: PyScope): PyClassInfo | undefined => {
    for (let s: PyScope | undefined = scope; s; s = s.parent)
      if (s.kind === "class") return classInfoByScope.get(s);
    return undefined;
  };

  const record = (
    tok: PyToken,
    scope: PyScope,
    lexical: boolean,
    isDef = false,
    isKwarg = false,
  ) => {
    if (tok.kind !== "id" || PY_KEYWORDS.has(tok.text)) return;
    const canonName = canonPyName(tok.text, scope.enclosingClassName);
    if (isDef && lexical) {
      if (scope.globals.has(canonName)) {
        scope.globalDefs.add(canonName);
      } else if (!scope.nonlocals.has(canonName)) {
        scope.defs.add(canonName);
        if (!scope.defPositions.has(canonName)) scope.defPositions.set(canonName, tok.start);
      }
    } else if (!lexical && !isKwarg) {
      findEnclosingClassInfo(scope)?.attrNames.add(canonName);
    }
    idents.push({
      start: tok.start,
      end: tok.end,
      text: tok.text,
      canonName,
      enclosingClassName: scope.enclosingClassName,
      scope,
      lexical,
      isDef,
      ...(isKwarg ? { isKwarg: true } : {}),
    });
  };

  const { scanCallArgs, parseParams, bindTarget, scanExpr } = createPythonExprScanner({
    tokens,
    makeScope,
    record,
    recordCall: (call) => calls.push(call),
    recordError: (reason) => syntaxErrors.push(reason),
  });

  const findStmtEnd = (start: number): number => {
    const hit = findPyTopLevel(
      tokens,
      start,
      tokens.length,
      (t) => t.kind === "nl" || t.kind === "dedent" || (t.kind === "op" && t.text === ";"),
    );
    return hit >= 0 ? hit : tokens.length;
  };

  const parseTypeParams = (idx: number, outer: PyScope) => {
    if (tokens[idx]?.kind !== "op" || tokens[idx]!.text !== "[") return { next: idx, scope: outer };
    const close = findPyMatchingClose(tokens, idx, tokens.length);
    const tpScope = makeScope("function", outer);
    parseParams(idx + 1, close, tpScope, outer);
    return { next: close + 1, scope: tpScope };
  };

  const parseSuite = (afterColon: number, scope: PyScope): number => {
    let idx = afterColon;
    while (idx < tokens.length && tokens[idx]?.kind === "nl") idx++;
    return tokens[idx]?.kind === "indent"
      ? parseBlock(idx + 1, scope)
      : parseSimpleLine(afterColon, scope);
  };

  const findOp = (from: number, to: number, op: string): number =>
    findPyTopLevel(tokens, from, to, (t) => t.kind === "op" && t.text === op);

  const findKw = (from: number, to: number, kw: string): number =>
    findPyTopLevel(tokens, from, to, (t) => t.kind === "id" && t.text === kw);

  const trackAssignedValue = (
    lhsFrom: number,
    lhsTo: number,
    rhsFrom: number,
    rhsTo: number,
    scope: PyScope,
  ) => {
    if (lhsTo - lhsFrom !== 1 || !isPyIdentName(tokens[lhsFrom])) return;
    const lhsCanon = canonPyName(tokens[lhsFrom]!.text, scope.enclosingClassName);
    const dictKeys = extractKnownPyDictKeys(tokens, rhsFrom, rhsTo, (name) =>
      lookupKnownPyDictVar(scope, name),
    );
    if (dictKeys.size > 0) scope.knownDictVars.set(lhsCanon, dictKeys);
    else scope.knownDictVars.delete(lhsCanon);
    const ctorName = extractConstructorCallName(tokens, rhsFrom, rhsTo, scope);
    if (rhsTo - rhsFrom === 1 && isPyIdentName(tokens[rhsFrom]))
      scope.aliases.set(lhsCanon, captureAliasName(scope, tokens[rhsFrom]!.text));
    else scope.aliases.delete(lhsCanon);
    if (ctorName) scope.instanceTypes.set(lhsCanon, ctorName);
    else scope.instanceTypes.delete(lhsCanon);
  };

  const parseSimpleLine = (start: number, scope: PyScope): number => {
    let idx = start;
    while (idx < tokens.length) {
      if (tokens[idx]?.kind === "nl") return idx + 1;
      if (tokens[idx]?.kind === "dedent") return idx;
      if (tokens[idx]?.kind === "op" && tokens[idx]!.text === ";") {
        idx++;
        continue;
      }
      const end = findStmtEnd(idx);
      const head = tokens[idx]!;
      if (head.kind === "id" && (head.text === "global" || head.text === "nonlocal")) {
        for (let k = idx + 1; k < end; k++) {
          if (isPyIdentName(tokens[k])) {
            const targetName = canonPyName(tokens[k]!.text, scope.enclosingClassName);
            (head.text === "global" ? scope.globals : scope.nonlocals).add(targetName);
            record(tokens[k]!, scope, true);
          }
        }
      } else if (head.kind === "id" && (head.text === "import" || head.text === "from")) {
        parsePyImportStatement({
          tokens,
          start: idx,
          end,
          isFrom: head.text === "from",
          onIdent: (t, lexical, isDef) => record(t, scope, lexical, isDef),
          onBinding: (binding) => imports.push({ ...binding, scope }),
          onWildcard: () => {
            scope.hasWildcardImport = true;
          },
        });
      } else if (head.kind === "id" && head.text === "del") {
        bindTarget(idx + 1, end, scope);
      } else if (
        head.kind === "id" &&
        head.text === "type" &&
        isPyIdentName(tokens[idx + 1]) &&
        (tokens[idx + 2]?.text === "=" || tokens[idx + 2]?.text === "[")
      ) {
        record(tokens[idx + 1]!, scope, true, true);
        const tp = parseTypeParams(idx + 2, scope);
        const eqIdx = findOp(tp.next, end, "=");
        if (eqIdx >= 0) scanExpr(eqIdx + 1, end, tp.scope);
      } else {
        const augIdx = findPyTopLevel(
          tokens,
          idx,
          end,
          (t) => t.kind === "op" && AUG_ASSIGN_OPS.has(t.text),
        );
        const eqIdx = findPyTopLevel(tokens, idx, end, (t) => t.kind === "op" && t.text === "=");
        const colonIdx = findPyTopLevel(tokens, idx, end, (t) => t.kind === "op" && t.text === ":");
        const startsWithKeyword = head.kind === "id" && PY_KEYWORDS.has(head.text);
        if (augIdx >= 0) {
          bindTarget(idx, augIdx, scope);
          scanExpr(augIdx + 1, end, scope);
        } else if (!startsWithKeyword && colonIdx > idx && (eqIdx < 0 || colonIdx < eqIdx)) {
          bindTarget(idx, colonIdx, scope);
          scanExpr(colonIdx + 1, eqIdx >= 0 ? eqIdx : end, scope);
          if (eqIdx >= 0) {
            scanExpr(eqIdx + 1, end, scope);
            trackAssignedValue(idx, colonIdx, eqIdx + 1, end, scope);
          }
        } else if (eqIdx >= 0) {
          const parts = splitPyTopLevel(tokens, idx, end, "=");
          const rhs = parts[parts.length - 1]!;
          // Bill = Bill(...) 的右侧仍调用原对象，不能先清除 Bill 的旧绑定。
          scanExpr(rhs.from, rhs.to, scope);
          for (let p = 0; p < parts.length - 1; p++) {
            bindTarget(parts[p]!.from, parts[p]!.to, scope);
            trackAssignedValue(parts[p]!.from, parts[p]!.to, rhs.from, rhs.to, scope);
          }
        } else scanExpr(idx, end, scope);
      }
      idx = end;
    }
    return idx;
  };

  const parseBlock = (start: number, scope: PyScope): number => {
    let idx = start;
    while (idx < tokens.length) {
      const tok = tokens[idx]!;
      if (tok.kind === "nl" || tok.kind === "indent") {
        idx++;
        continue;
      }
      if (tok.kind === "dedent") return idx + 1;
      if (tok.kind === "op" && tok.text === "@") {
        const decEnd = findStmtEnd(idx + 1);
        scanExpr(idx + 1, decEnd, scope);
        idx = tokens[decEnd]?.kind === "nl" ? decEnd + 1 : decEnd;
        continue;
      }
      const isAsync = tok.kind === "id" && tok.text === "async";
      const kw = isAsync ? tokens[idx + 1] : tok;
      const kwIdx = isAsync ? idx + 1 : idx;
      if (kw?.kind === "id" && kw.text === "def" && isPyIdentName(tokens[kwIdx + 1])) {
        const fnNameTok = tokens[kwIdx + 1]!;
        record(fnNameTok, scope, true, true);
        const tp = parseTypeParams(kwIdx + 2, scope);
        const fnScope = makeScope("function", tp.scope);
        const paramStarts = new Set<number>();
        const params: PyParamInfo[] = [];
        let cur = tp.next;
        if (tokens[cur]?.text === "(") {
          const close = findPyMatchingClose(tokens, cur, tokens.length);
          parseParams(cur + 1, close, fnScope, tp.scope, paramStarts, params);
          cur = close + 1;
        }
        funcs.push({ fnScope, nameTok: fnNameTok, nameScope: scope, paramStarts, params });
        const colon = findOp(cur, tokens.length, ":");
        if (colon < 0) return findStmtEnd(idx) + 1;
        if (tokens[cur]?.text === "->") scanExpr(cur + 1, colon, tp.scope);
        idx = parseSuite(colon + 1, fnScope);
      } else if (
        !isAsync &&
        kw?.kind === "id" &&
        kw.text === "class" &&
        isPyIdentName(tokens[kwIdx + 1])
      ) {
        const nameTok = tokens[kwIdx + 1]!;
        record(nameTok, scope, true, true);
        const tp = parseTypeParams(kwIdx + 2, scope);
        let cur = tp.next;
        let hasUnknownBase = false;
        const baseRefs: PyClassInfo["baseRefs"] = [];
        if (tokens[cur]?.text === "(") {
          const close = findPyMatchingClose(tokens, cur, tokens.length);
          for (const arg of splitPyTopLevel(tokens, cur + 1, close, ",")) {
            // 限定名基类与普通构造调用使用同一条模块解析路径，保留声明时的导入别名。
            const callee = extractPyCallee(tokens, arg.to, tp.scope, arg.from);
            if (callee) baseRefs.push({ callee, scope: tp.scope });
            else if (arg.to > arg.from) hasUnknownBase = true;
          }
          scanCallArgs(cur + 1, close, tp.scope);
          cur = close + 1;
        }
        const colon = findOp(cur, tokens.length, ":");
        if (colon < 0) return findStmtEnd(idx) + 1;
        const classScope = makeScope("class", tp.scope, nameTok.text);
        const clsInfo: PyClassInfo = {
          classScope,
          classSymbolScope: scope,
          className: canonPyName(nameTok.text, scope.enclosingClassName),
          baseRefs,
          hasUnknownBase,
          attrNames: new Set(),
        };
        classes.push(clsInfo);
        classInfoByScope.set(classScope, clsInfo);
        idx = parseSuite(colon + 1, classScope);
      } else if (kw?.kind === "id" && COMPOUND_HEADS.has(kw.text)) {
        const colon = findOp(kwIdx + 1, findStmtEnd(kwIdx), ":");
        if (colon >= 0) {
          if (kw.text === "for") {
            const inIdx = findKw(kwIdx + 1, colon, "in");
            if (inIdx >= 0) {
              bindTarget(kwIdx + 1, inIdx, scope);
              scanExpr(inIdx + 1, colon, scope);
            }
          } else if (kw.text === "with") {
            let ws = kwIdx + 1;
            let we = colon;
            if (tokens[ws]?.text === "(" && findPyMatchingClose(tokens, ws, we) === we - 1) {
              ws++;
              we--;
            }
            for (const item of splitPyTopLevel(tokens, ws, we, ",")) {
              const asIdx = findKw(item.from, item.to, "as");
              scanExpr(item.from, asIdx >= 0 ? asIdx : item.to, scope);
              if (asIdx >= 0) bindTarget(asIdx + 1, item.to, scope);
            }
          } else if (kw.text === "except") {
            const exStart = tokens[kwIdx + 1]?.text === "*" ? kwIdx + 2 : kwIdx + 1;
            const asIdx = findKw(exStart, colon, "as");
            scanExpr(exStart, asIdx >= 0 ? asIdx : colon, scope);
            if (asIdx >= 0 && isPyIdentName(tokens[asIdx + 1]))
              record(tokens[asIdx + 1]!, scope, true, true);
          } else if (kw.text === "case") {
            const ifIdx = findKw(kwIdx + 1, colon, "if");
            scanPyCasePattern(tokens, kwIdx + 1, ifIdx >= 0 ? ifIdx : colon, (t, lex, isDef) =>
              record(t, scope, lex, isDef),
            );
            if (ifIdx >= 0) scanExpr(ifIdx + 1, colon, scope);
          } else scanExpr(kwIdx + 1, colon, scope);
          idx = parseSuite(colon + 1, scope);
        } else idx = parseSimpleLine(idx, scope);
      } else idx = parseSimpleLine(idx, scope);
    }
    return idx;
  };

  parseBlock(0, moduleScope);
  return {
    moduleScope,
    scopes,
    idents,
    classes,
    funcs,
    calls,
    imports,
    nonCodeRanges,
    syntaxErrors,
  };
}
