import { resolveVisualPlaceholder } from "./privacy-lookalike.js";

const BODY = /(?:LCODE_[A-Z]+_[a-f0-9]{32}|[LI1]_[A-Z0-9]{2,6}_[A-Z0-9]{8})/giu;
// 变量嵌套展开可能连续闭合两个 ${…}，对象键和解构也会紧邻单左括号。
// 只按变量位置辨别这些语法，双左括号、签发类别和摘要仍独立检查，不能放过同一参数里的残片。
const DOUBLE_BRACED_LONG = /\{\{\s*LCODE_|(?<!\$\{)LCODE_[A-Z0-9_]{0,64}[\t ]{0,8}\}\}/iu;
const SINGLE_BRACED_LONG =
  /(?<!\$)\{\s*LCODE_(?![A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*\s*(?:[:,=]|\}\s*=))/iu;
const RESERVED_LONG =
  /LCODE_(?:KEY|TOKEN|PASSWORD|PRIVATEKEY|CREDENTIAL|SECRET|EMAIL|PHONE|CNID|USCC|PLATE|LANDLINE|WALLET|WALLETARRAY|MNEMONIC|WORD|RULE|KNOWN)_/iu;
const HASH_LIKE_LONG = /LCODE_[A-Z]+_(?:[A-F0-9]{8}|[A-Z0-9]{24})/iu;
const STRICT_VISUAL =
  /(?:\{\{[\t ]*[LI1]_[A-Z0-9]{2,6}_[A-Z0-9]{8}[\t ]*\}\}|(?<![\p{L}\p{N}_])L_[A-Z]{2,6}_[A-Z0-9]{8}(?![\p{L}\p{N}_]))/iu;
const WORD = /[\p{L}\p{N}_]/u;
const MAX_TEXT = 8_000_000;
const MAX_TOKENS = 20_000;
const MAX_TAIL = 128;

export class UnknownPrivacyPlaceholderError extends Error {
  readonly code = "unknown_privacy_placeholder";

  constructor(readonly stage: "request_input" | "tool_input") {
    super(
      stage === "request_input"
        ? "Unknown privacy placeholder in input. Remove copied placeholders or start a new conversation with the original context."
        : "Unknown privacy placeholder in tool arguments. Check previous tool results, then ask the model to rebuild the arguments from the original source.",
    );
  }
}

function assertNoUnknownPlaceholder(text: string): void {
  if (
    DOUBLE_BRACED_LONG.test(text) ||
    SINGLE_BRACED_LONG.test(text) ||
    RESERVED_LONG.test(text) ||
    HASH_LIKE_LONG.test(text) ||
    STRICT_VISUAL.test(text)
  ) {
    throw new UnknownPrivacyPlaceholderError("tool_input");
  }
}

/** 只容忍已知 hash 与视觉短令牌的展示/形似变化；边界先验证，再一次性恢复原值。 */
export function restorePrivacyTokens(
  text: string,
  values: ReadonlyMap<string, string>,
  strict: boolean,
  json: boolean,
): string {
  if (text.length > MAX_TEXT) throw new Error("Privacy text budget exceeded");
  let end = 0,
    result = "",
    count = 0;
  for (const match of text.matchAll(BODY)) {
    if (++count > MAX_TOKENS) throw new Error("Privacy match budget exceeded");
    let start = match.index!,
      stop = start + match[0].length;
    const left = text.slice(Math.max(0, start - 10), start).match(/\{{1,2}[\t ]{0,8}$/u);
    const right = text.slice(stop, stop + 10).match(/^[\t ]{0,8}\}{1,2}/u);
    if (left) start -= left[0].length;
    if (right) stop += right[0].length;
    const raw = text.slice(start, stop);
    const isLong = /^LCODE_/iu.test(match[0]);
    const exact = isLong
      ? /^\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}$/u.test(raw)
      : /^\{\{[LI1]_[A-Z0-9]{2,6}_[A-Z0-9]{8}\}\}$/iu.test(raw);
    if (
      !exact &&
      (WORD.test(text[start - 1] ?? "") ||
        text[start - 1] === "{" ||
        WORD.test(text[stop] ?? "") ||
        text[stop] === "}")
    )
      continue;
    const canonical = isLong
      ? `{{${match[0].slice(0, -32).toUpperCase()}${match[0].slice(-32).toLowerCase()}}}`
      : resolveVisualPlaceholder(match[0], values);
    const value = canonical ? values.get(canonical) : undefined;
    if (value === undefined) continue;
    const between = text.slice(end, start);
    if (strict) assertNoUnknownPlaceholder(between);
    result += between + (json ? JSON.stringify(value).slice(1, -1) : value);
    end = stop;
  }
  const tail = text.slice(end);
  if (strict) assertNoUnknownPlaceholder(tail);
  return result + tail;
}

/** 保留最后一个可能含 token 的词及边界；超长普通词按有界窗口放出，避免整流缓存。 */
export class PrivacyStreamingRestorer {
  private tail = "";
  private previous = "";
  constructor(private restore: (text: string) => string) {}
  get pendingBytes(): number {
    return Buffer.byteLength(this.tail);
  }
  push(text: string): string {
    const value = this.tail + text;
    let cut = value.length;
    // 只保留可能的 token 后缀，普通 chunk 立即透传，保持文本、reasoning 与工具事件顺序。
    for (let i = Math.max(0, value.length - MAX_TAIL); i < value.length; i++) {
      // 已有完整原子不能被其内部的单花括号/裸 body 当作另一个待定变体切开。
      if (i > 0 && value[i - 1] === "{") continue;
      if (value[i] !== "{" && WORD.test(i ? value[i - 1]! : this.previous)) continue;
      const suffix = value.slice(i);
      if (!/^[{li1]/iu.test(suffix)) continue;
      const braced = suffix.startsWith("{");
      const body = suffix.replace(/^\{{1,2}[\t ]{0,8}/u, "");
      const upper = body.toUpperCase();
      const partialLong =
        "LCODE_".startsWith(upper) ||
        /^LCODE_[A-Z]{0,24}$/iu.test(body) ||
        /^LCODE_[A-Z]{1,24}_[a-f0-9]{0,32}[\t ]{0,8}\}?$/iu.test(body);
      const allowVisualStart = braced || /^L(?:_|$)/iu.test(body) || /^[I1]_/iu.test(body);
      const partialVisual =
        allowVisualStart &&
        (/^[LI1]_?$/iu.test(body) ||
          /^[LI1]_[A-Z0-9]{0,6}$/iu.test(body) ||
          /^[LI1]_[A-Z0-9]{2,6}_[A-Z0-9]{0,8}[\t ]{0,8}\}?$/iu.test(body));
      const completeVariantLong =
        /^(?:\{{1,2}[\t ]{0,8})?LCODE_[A-Z]{1,24}_[a-f0-9]{32}[\t ]{0,8}\}{1,2}$/iu.test(suffix) &&
        !/^\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}$/u.test(suffix);
      const completeVariantVisual =
        allowVisualStart &&
        /^(?:\{{1,2}[\t ]{0,8})?[LI1]_[A-Z0-9]{2,6}_[A-Z0-9]{8}[\t ]{0,8}\}{1,2}$/iu.test(suffix) &&
        !/^\{\{[LI1]_[A-Z0-9]{2,6}_[A-Z0-9]{8}\}\}$/iu.test(suffix);
      if (
        ((partialLong || partialVisual) && !suffix.endsWith("}}")) ||
        completeVariantLong ||
        completeVariantVisual
      ) {
        cut = i;
        break;
      }
    }
    this.tail = value.slice(cut);
    const prefix = value.slice(0, cut);
    const restored = this.restore(this.previous + prefix).slice(this.previous.length);
    this.previous = prefix.slice(-1) || this.previous;
    return restored;
  }
  finish(): string {
    const result = this.restore(this.previous + this.tail).slice(this.previous.length);
    this.tail = "";
    this.previous = "";
    return result;
  }
}
