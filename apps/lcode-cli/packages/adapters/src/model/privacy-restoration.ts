const BODY = /LCODE_[A-Z]+_[a-f0-9]{32}/giu;
const WORD = /[\p{L}\p{N}_]/u;
const MAX_TEXT = 8_000_000;
const MAX_TOKENS = 20_000;
const MAX_TAIL = 128;

/** 只容忍已知 hash 的展示语法变化；边界先验证，再一次性恢复原值。 */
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
    const exact = /^\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}$/u.test(text.slice(start, stop));
    if (
      !exact &&
      (WORD.test(text[start - 1] ?? "") ||
        text[start - 1] === "{" ||
        WORD.test(text[stop] ?? "") ||
        text[stop] === "}")
    )
      continue;
    const canonical = `{{${match[0].slice(0, -32).toUpperCase()}${match[0].slice(-32).toLowerCase()}}}`;
    const value = values.get(canonical);
    if (value === undefined) continue;
    const between = text.slice(end, start);
    if (strict && /LCODE_/iu.test(between)) throw new Error("Unknown privacy placeholder");
    result += between + (json ? JSON.stringify(value).slice(1, -1) : value);
    end = stop;
  }
  const tail = text.slice(end);
  if (strict && /LCODE_/iu.test(tail)) throw new Error("Unknown privacy placeholder");
  return result + tail;
}

/** 保留最后一个可能含 token 的词及边界；超长普通词按有界窗口放出，避免整流缓存。 */
export class PrivacyStreamingRestorer {
  private tail = "";
  private previous = "";
  constructor(private restore: (text: string) => string) {}
  push(text: string): string {
    const value = this.tail + text;
    let cut = value.length;
    // 只保留可能的 token 后缀，普通 chunk 立即透传，保持文本、reasoning 与工具事件顺序。
    for (let i = Math.max(0, value.length - MAX_TAIL); i < value.length; i++) {
      // 已有完整原子不能被其内部的单花括号/裸 body 当作另一个待定变体切开。
      if (i > 0 && value[i - 1] === "{") continue;
      if (value[i] !== "{" && WORD.test(i ? value[i - 1]! : this.previous)) continue;
      const suffix = value.slice(i);
      if (!/^[{l]/iu.test(suffix)) continue;
      const body = suffix.replace(/^\{{1,2}[\t ]{0,8}/u, "");
      const prefix = "LCODE_";
      const partial =
        prefix.startsWith(body.toUpperCase()) ||
        /^LCODE_[A-Z]{0,24}$/iu.test(body) ||
        /^LCODE_[A-Z]{1,24}_[a-f0-9]{0,32}[\t ]{0,8}\}?$/iu.test(body);
      const completeVariant =
        /^(?:\{{1,2}[\t ]{0,8})?LCODE_[A-Z]{1,24}_[a-f0-9]{32}[\t ]{0,8}\}{1,2}$/iu.test(suffix) &&
        !/^\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}$/u.test(suffix);
      if ((partial && !suffix.endsWith("}}")) || completeVariant) {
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
