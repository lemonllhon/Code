import { findPyMatchingClose, isPyIdentName, type PyToken } from "./rename-python-lexer.js";

export interface PyCallee {
  readonly nameTok: PyToken;
  readonly chain: readonly string[];
  readonly isAttribute: boolean;
  readonly receiverClass?: string;
}

// 必须在扫描调用时保留实例来源，不能等到整个文件解析完再用最后一次赋值反推此前的接收者。
interface ReceiverScope {
  readonly enclosingClassName?: string;
  readonly parent?: ReceiverScope;
  readonly aliases: ReadonlyMap<string, string>;
  readonly defs: ReadonlySet<string>;
  readonly instanceTypes: ReadonlyMap<string, string>;
}

export function canonPyName(raw: string, enclosingClassName?: string): string {
  const norm = raw.normalize("NFKC");
  if (!enclosingClassName) return norm;
  if (!norm.startsWith("__") || norm.endsWith("__")) return norm;
  const baseCls = enclosingClassName.normalize("NFKC").replace(/^_+/u, "");
  return baseCls.length > 0 ? `_${baseCls}${norm}` : norm;
}

// 别名在赋值时已解析到当时的来源，后续不能再次沿最终映射追踪，否则重赋值会篡改先前的绑定。
export function captureAliasName(scope: ReceiverScope, name: string): string {
  const canonical = canonPyName(name, scope.enclosingClassName);
  for (let cur: ReceiverScope | undefined = scope; cur; cur = cur.parent) {
    const hit = cur.aliases.get(canonical);
    if (hit) return hit;
    if (cur.defs.has(canonical)) break;
  }
  return name;
}

// 只剥离覆盖整个表达式的配对括号，避免把普通调用或元组误判为 partial 的目标名。
function unwrap(tokens: readonly PyToken[], start: number, end: number) {
  while (
    end - start >= 2 &&
    tokens[start]?.text === "(" &&
    tokens[end - 1]?.text === ")" &&
    findPyMatchingClose(tokens, start, end) === end - 1
  ) {
    start++;
    end--;
  }
  return { start, end };
}

function receiverClass(
  tokens: readonly PyToken[],
  end: number,
  scope: ReceiverScope,
): string | undefined {
  const recv = tokens[end - 1];
  if (!recv) return;
  if (recv.kind === "id" && tokens[end - 2]?.text !== ".") {
    return recv.text === "self"
      ? scope.enclosingClassName
      : scope.instanceTypes.get(recv.text.normalize("NFKC"));
  }
  if (recv.text !== ")") return;
  let depth = 0;
  for (let k = end - 1; k >= 0; k--) {
    const t = tokens[k]!;
    if (t.kind !== "op") continue;
    if (t.text === ")") depth++;
    if (t.text === "(" && --depth === 0) {
      const ctor = tokens[k - 1];
      if (isPyIdentName(ctor) && tokens[k - 2]?.text !== ".")
        return captureAliasName(scope, ctor.text);
      return;
    }
  }
}

/** 普通调用和 partial 首参使用相同的限定名与接收者表示。 */
export function extractPyCallee(
  tokens: readonly PyToken[],
  end: number,
  scope: ReceiverScope,
  start?: number,
): PyCallee | undefined {
  if (start !== undefined) ({ start, end } = unwrap(tokens, start, end));
  const nameTok = tokens[end - 1];
  if (!nameTok || !isPyIdentName(nameTok)) return;
  const isAttribute = tokens[end - 2]?.text === ".";
  const chain = [nameTok.text];
  let k = end - 1;
  while (k >= 2 && tokens[k - 1]?.text === "." && isPyIdentName(tokens[k - 2])) {
    chain.unshift(tokens[k - 2]!.text);
    k -= 2;
  }
  // 首参为普通表达式时不把末尾标识符误认为被预绑定的目标。
  if (start !== undefined && k !== start && tokens[k - 1]?.text !== ".") return;
  if (!isAttribute || chain.length > 1) chain[0] = captureAliasName(scope, chain[0]!);
  return {
    nameTok,
    isAttribute,
    chain,
    receiverClass: isAttribute ? receiverClass(tokens, end - 2, scope) : undefined,
  };
}

/** 若表达式是 `ClassName()` 构造调用，返回类名；否则返回 undefined。 */
export function extractConstructorCallName(
  tokens: readonly PyToken[],
  from: number,
  to: number,
  scope: ReceiverScope,
): string | undefined {
  const { start: s, end: e } = unwrap(tokens, from, to);
  if (
    e - s >= 2 &&
    isPyIdentName(tokens[s]) &&
    tokens[s + 1]?.kind === "op" &&
    tokens[s + 1]!.text === "(" &&
    findPyMatchingClose(tokens, s + 1, e) === e - 1
  ) {
    return captureAliasName(scope, tokens[s]!.text);
  }
  return undefined;
}
