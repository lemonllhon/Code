import {
  findPyMatchingClose,
  findPyTopLevel,
  isPyIdentName,
  splitPyTopLevel,
  type PyToken,
} from "./rename-python-lexer.js";

export type PyParamKind =
  | "positional_only"
  | "positional_or_keyword"
  | "var_positional"
  | "keyword_only"
  | "var_keyword";

export interface PyParamInfo {
  readonly start: number;
  readonly end: number;
  readonly name: string;
  readonly canonName: string;
  readonly kind: PyParamKind;
}

export interface PyImportBindingSpec {
  readonly kind: "module" | "from" | "wildcard";
  readonly module: string;
  readonly level: number;
  readonly importedName?: string;
  readonly localName?: string;
}

const LAMBDA_STOP_OPS = new Set(", ; : = := += -= *= /= //= %= **= &= |= ^= <<= >>= @=".split(" "));

export function findPyLambdaBodyEnd(tokens: readonly PyToken[], from: number, to: number): number {
  let depth = 0;
  for (let k = from; k < to; k++) {
    const t = tokens[k]!;
    if (t.kind === "op" && (t.text === "(" || t.text === "[" || t.text === "{")) depth++;
    else if (t.kind === "op" && (t.text === ")" || t.text === "]" || t.text === "}")) {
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
}

export function extractPyCalleeChain(
  tokens: readonly PyToken[],
  openParenIdx: number,
): { calleeTok?: PyToken; calleeIsAttr: boolean; calleeChain: string[]; calleeBaseTok?: PyToken } {
  const prev = openParenIdx > 0 ? tokens[openParenIdx - 1] : undefined;
  const calleeTok = prev?.kind === "id" ? prev : undefined;
  const calleeIsAttr = Boolean(
    openParenIdx >= 2 &&
    tokens[openParenIdx - 2]?.kind === "op" &&
    tokens[openParenIdx - 2]!.text === ".",
  );
  const calleeChain: string[] = [];
  let calleeBaseTok = calleeTok;
  if (calleeTok) {
    calleeChain.unshift(calleeTok.text);
    let k = openParenIdx - 1;
    while (
      k >= 2 &&
      tokens[k - 1]?.kind === "op" &&
      tokens[k - 1]!.text === "." &&
      isPyIdentName(tokens[k - 2])
    ) {
      calleeBaseTok = tokens[k - 2]!;
      calleeChain.unshift(calleeBaseTok.text);
      k -= 2;
    }
  }
  return { calleeTok, calleeIsAttr, calleeChain, calleeBaseTok };
}

/** 解码 Python 普通字符串字面量（排除 bytes `b"..."`），供 `**{"key": val}` 已知键核验使用。 */
export function decodePyStringLiteral(raw: string): string | undefined {
  const match = /^([rRuUbB]{0,2})('''|"""|'|")([\s\S]*)\2$/u.exec(raw);
  if (!match) return undefined;
  const prefix = match[1] ?? "";
  if (/[bB]/u.test(prefix)) return undefined;
  const body = match[3] ?? "";
  if (/[rR]/u.test(prefix)) return body;
  return body.replace(
    /\\(?:(\r?\n)|([\\'"abfnrtv])|x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/gu,
    (full, nl, simple, hex2, hex4, hex8) => {
      if (nl !== undefined) return "";
      if (simple !== undefined) {
        const map: Record<string, string> = {
          "\\": "\\",
          "'": "'",
          '"': '"',
          a: "\x07",
          b: "\b",
          f: "\f",
          n: "\n",
          r: "\r",
          t: "\t",
          v: "\v",
        };
        return map[simple] ?? full;
      }
      const code = Number.parseInt(hex2 ?? hex4 ?? hex8, 16);
      if (!Number.isFinite(code) || code > 0x10ffff) return full;
      return String.fromCodePoint(code);
    },
  );
}

function decodeAdjacentPyStrings(
  tokens: readonly PyToken[],
  from: number,
  to: number,
): string | undefined {
  if (from >= to) return undefined;
  let out = "";
  for (let i = from; i < to; i++) {
    const tok = tokens[i];
    if (!tok || tok.kind !== "lit") return undefined;
    const part = decodePyStringLiteral(tok.text);
    if (part === undefined) return undefined;
    out += part;
  }
  return out;
}

/**
 * 提取表达式中可静态确定的字典键名集合，覆盖：
 * - 字典字面量 `{"tax": 2, **other}`
 * - 构造调用 `dict(tax=2, **other)` / `dict([("tax", 2)])`
 * - 同作用域内已记录的常量字典变量 `opts`
 */
export function extractKnownPyDictKeys(
  tokens: readonly PyToken[],
  from: number,
  to: number,
  lookupKnownVar?: (name: string) => ReadonlySet<string> | undefined,
  depth = 0,
): Set<string> {
  const keys = new Set<string>();
  if (depth > 4) return keys;
  let s = from;
  let e = to;
  while (
    e - s >= 2 &&
    tokens[s]?.kind === "op" &&
    tokens[s]!.text === "(" &&
    findPyMatchingClose(tokens, s, e) === e - 1
  ) {
    s++;
    e--;
  }
  if (s >= e) return keys;
  const first = tokens[s]!;
  if (e - s === 1 && isPyIdentName(first) && lookupKnownVar) {
    const hit = lookupKnownVar(first.text);
    if (hit) for (const k of hit) keys.add(k);
    return keys;
  }
  if (first.kind === "op" && first.text === "{" && findPyMatchingClose(tokens, s, e) === e - 1) {
    for (const entry of splitPyTopLevel(tokens, s + 1, e - 1, ",")) {
      if (entry.from >= entry.to) continue;
      if (tokens[entry.from]?.kind === "op" && tokens[entry.from]!.text === "**") {
        for (const k of extractKnownPyDictKeys(
          tokens,
          entry.from + 1,
          entry.to,
          lookupKnownVar,
          depth + 1,
        ))
          keys.add(k);
        continue;
      }
      const colon = findPyTopLevel(
        tokens,
        entry.from,
        entry.to,
        (t) => t.kind === "op" && t.text === ":",
      );
      if (colon > entry.from) {
        const decoded = decodeAdjacentPyStrings(tokens, entry.from, colon);
        if (decoded !== undefined) keys.add(decoded);
      }
    }
    return keys;
  }
  if (
    first.kind === "id" &&
    first.text === "dict" &&
    tokens[s + 1]?.kind === "op" &&
    tokens[s + 1]!.text === "(" &&
    findPyMatchingClose(tokens, s + 1, e) === e - 1
  ) {
    const args = splitPyTopLevel(tokens, s + 2, e - 1, ",");
    for (const arg of args) {
      if (arg.from >= arg.to) continue;
      if (tokens[arg.from]?.kind === "op" && tokens[arg.from]!.text === "**") {
        for (const k of extractKnownPyDictKeys(
          tokens,
          arg.from + 1,
          arg.to,
          lookupKnownVar,
          depth + 1,
        ))
          keys.add(k);
      } else if (
        arg.to - arg.from >= 3 &&
        isPyIdentName(tokens[arg.from]) &&
        tokens[arg.from + 1]?.kind === "op" &&
        tokens[arg.from + 1]!.text === "="
      ) {
        keys.add(tokens[arg.from]!.text);
      } else if (
        tokens[arg.from]?.kind === "op" &&
        (tokens[arg.from]!.text === "[" || tokens[arg.from]!.text === "(") &&
        findPyMatchingClose(tokens, arg.from, arg.to) === arg.to - 1
      ) {
        for (const pair of splitPyTopLevel(tokens, arg.from + 1, arg.to - 1, ",")) {
          if (
            pair.to - pair.from < 2 ||
            !(tokens[pair.from]?.text === "(" || tokens[pair.from]?.text === "[") ||
            findPyMatchingClose(tokens, pair.from, pair.to) !== pair.to - 1
          )
            continue;
          const pairItems = splitPyTopLevel(tokens, pair.from + 1, pair.to - 1, ",");
          if (pairItems.length >= 2) {
            const decoded = decodeAdjacentPyStrings(tokens, pairItems[0]!.from, pairItems[0]!.to);
            if (decoded !== undefined) keys.add(decoded);
          }
        }
      }
    }
  }
  return keys;
}

/** 解析 `import ...` 与 `from ... import ...` 的绑定清单及标识符登记。 */
export function parsePyImportStatement(params: {
  tokens: readonly PyToken[];
  start: number;
  end: number;
  isFrom: boolean;
  onIdent: (tok: PyToken, lexical: boolean, isDef: boolean) => void;
  onBinding: (binding: PyImportBindingSpec) => void;
  onWildcard: () => void;
}): void {
  const { tokens, start, end, isFrom, onIdent, onBinding, onWildcard } = params;
  const parseItems = (from: number, to: number, module: string, level: number) => {
    for (const item of splitPyTopLevel(tokens, from, to, ",")) {
      if (item.from >= item.to) continue;
      const asIdx = findPyTopLevel(
        tokens,
        item.from,
        item.to,
        (t) => t.kind === "id" && t.text === "as",
      );
      if (asIdx >= 0 && isPyIdentName(tokens[asIdx + 1])) {
        const modParts: string[] = [];
        for (let k = item.from; k < asIdx; k++) {
          if (isPyIdentName(tokens[k])) {
            onIdent(tokens[k]!, false, false);
            modParts.push(tokens[k]!.text);
          }
        }
        const localTok = tokens[asIdx + 1]!;
        onIdent(localTok, true, true);
        if (isFrom && modParts.length === 1) {
          onBinding({
            kind: "from",
            module,
            level,
            importedName: modParts[0]!,
            localName: localTok.text,
          });
        } else if (!isFrom && modParts.length > 0) {
          onBinding({
            kind: "module",
            module: modParts.join("."),
            level: 0,
            localName: localTok.text,
          });
        }
      } else if (isPyIdentName(tokens[item.from])) {
        const headTok = tokens[item.from]!;
        onIdent(headTok, true, true);
        const modParts = [headTok.text];
        if (!isFrom) {
          for (let k = item.from + 1; k < item.to; k++) {
            if (isPyIdentName(tokens[k])) {
              onIdent(tokens[k]!, false, false);
              modParts.push(tokens[k]!.text);
            }
          }
        }
        onBinding(
          isFrom
            ? {
                kind: "from",
                module,
                level,
                importedName: headTok.text,
                localName: headTok.text,
              }
            : {
                kind: "module",
                module: modParts.join("."),
                level: 0,
                localName: headTok.text,
              },
        );
      }
    }
  };

  if (!isFrom) {
    parseItems(start + 1, end, "", 0);
    return;
  }
  const impIdx = findPyTopLevel(
    tokens,
    start + 1,
    end,
    (t) => t.kind === "id" && t.text === "import",
  );
  if (impIdx < 0) return;
  let level = 0;
  const modParts: string[] = [];
  for (let k = start + 1; k < impIdx; k++) {
    const t = tokens[k]!;
    if (t.kind === "op" && t.text === ".") level++;
    else if (t.kind === "op" && t.text === "...") level += 3;
    else if (isPyIdentName(t)) {
      onIdent(t, false, false);
      modParts.push(t.text);
    }
  }
  const module = modParts.join(".");
  let ls = impIdx + 1;
  let le = end;
  if (tokens[ls]?.text === "(" && findPyMatchingClose(tokens, ls, end) < end) {
    le = findPyMatchingClose(tokens, ls, end);
    ls++;
  }
  if (tokens[ls]?.kind === "op" && tokens[ls]!.text === "*") {
    onWildcard();
    onBinding({ kind: "wildcard", module, level });
  } else {
    parseItems(ls, le, module, level);
  }
}

export function scanPyCasePattern(
  tokens: readonly PyToken[],
  from: number,
  to: number,
  onIdent: (tok: PyToken, lexical: boolean, isDef: boolean) => void,
): void {
  for (let i = from; i < to; i++) {
    const t = tokens[i]!;
    if (!isPyIdentName(t) || t.text === "_") continue;
    const prev = i > from ? tokens[i - 1] : undefined;
    const next = i + 1 < to ? tokens[i + 1] : undefined;
    if (prev?.text === "." || next?.text === "." || next?.text === "(" || next?.text === "=") {
      onIdent(t, next?.text !== "=" && prev?.text !== ".", false);
    } else {
      onIdent(t, true, true);
    }
  }
}
