type MarkupKind = "dsml" | "xml_function_calls" | "tool_call_tag";

interface MarkupCheck {
  leaked: boolean;
  kind?: MarkupKind;
  leadingCleanText: string;
  hasSubstantiveCleanText: boolean;
}

const PREFIX_LIMIT = 48;
const XML_NAMES = ["function_calls", "invoke", "antml:function_calls", "antml:invoke", "tool_call"];
const DSML_NAMES = ["function_calls", "calls", "invoke"];

// 只对短候选串做匹配。遇到 <div> 之类的正常标签，在第一个有歧义的字符消失时立即释放。
function classifyPrefix(prefix: string): MarkupKind | "pending" | undefined {
  const name = prefix.slice(1).trimStart().toLowerCase();
  const dsml = /^[|｜]/u.test(name);
  const names = dsml ? DSML_NAMES : XML_NAMES;
  let tag = name;
  if (dsml) {
    tag = name.replace(/^[\s|｜]+/u, "");
    if ("dsml".startsWith(tag)) return "pending";
    if (!tag.startsWith("dsml")) return;
    tag = tag.slice(4).replace(/^[\s|｜]+/u, "");
  } else if (/^(?:antml:)?invoke\b/u.test(tag)) {
    // 单独的 invoke 也是合法 XML 元素，只有 name 属性表示调用。
    const rest = tag.replace(/^(?:antml:)?invoke/u, "");
    if (!rest) return "pending";
    if (!/^\s/u.test(rest)) return;
    const attribute = rest.trimStart();
    if (/^name\s*=/u.test(attribute)) return "xml_function_calls";
    return "name".startsWith(attribute) || /^name\s*$/u.test(attribute) ? "pending" : undefined;
  }
  if (names.some((key) => tag.startsWith(key) && /^[\s/>]/u.test(tag.slice(key.length)))) {
    return dsml ? "dsml" : tag.startsWith("tool_call") ? "tool_call_tag" : "xml_function_calls";
  }
  return names.some((key) => key.startsWith(tag)) ? "pending" : undefined;
}

// 维护 Markdown 行内引号与围栏的长度，分片落在反引号中间也不能将示例当成真实调用。
class MarkdownQuotes {
  private opened = "";
  private run = "";

  quoted(char: string): boolean {
    if (this.run && char !== this.run[0]) {
      if (!this.opened) {
        if (this.run[0] === "`" || this.run.length >= 3) this.opened = this.run;
      } else if (
        this.run === this.opened ||
        (this.opened.length >= 3 && this.run.startsWith(this.opened))
      ) {
        this.opened = "";
      }
      this.run = "";
    }
    if (char === "`" || char === "~") this.run += char;
    return Boolean(this.opened || this.run);
  }
}

function hasCallStructure(tag: string): boolean {
  return (
    /\b(?:invoke|parameter)\b|\bname\s*=/iu.test(tag) ||
    /<tool_call\b[^>]*>\s*(?:\{|\[)/iu.test(tag) ||
    /["'](?:name|arguments|parameters)["']\s*:/iu.test(tag)
  );
}

// 同一个扫描器负责逐块放行与最终判定。它只持有未定的短前缀，不另存脚本正文。
export class RawToolMarkupGuard {
  private readonly quotes = new MarkdownQuotes();
  private pending = "";
  private plain = false;
  private kind?: MarkupKind;
  private visibleLength = 0;

  constructor(private readonly toolsExposedCount: number) {}

  get holding(): boolean {
    return Boolean(this.pending || this.kind);
  }

  push(chunk: string): string {
    if (this.kind) return "";
    if (this.plain) return chunk;
    const text = this.pending + chunk;
    this.pending = "";
    if (!this.visibleLength && text.length < PREFIX_LIMIT && !text.trim()) {
      this.pending = text;
      return "";
    }
    let cursor = 0;
    while (cursor < text.length) {
      const char = text[cursor]!;
      if (this.toolsExposedCount > 0 && char !== "<" && char.trim()) {
        this.plain = true;
        break;
      }
      if (this.quotes.quoted(char) || char !== "<") {
        cursor++;
        continue;
      }
      let end = cursor + 1;
      let match: ReturnType<typeof classifyPrefix> = "pending";
      while (match === "pending" && end < text.length && end - cursor < PREFIX_LIMIT) {
        match = classifyPrefix(text.slice(cursor, ++end));
      }
      // 已知 DSML 前缀后可能有大量分隔符，不能用预读上限直接放行。其余文本仍按完整名称识别。
      if (
        match === "pending" &&
        end - cursor === PREFIX_LIMIT &&
        /^<\s*[|｜]/u.test(text.slice(cursor, end))
      ) {
        match = "dsml";
      }
      if (match && (match !== "pending" || end - cursor < PREFIX_LIMIT)) {
        // 全空白前奏也不要先产生一个空正文块。非空前文仍立即交付。
        const safe =
          !this.visibleLength && end < PREFIX_LIMIT && !text.slice(0, cursor).trim() ? 0 : cursor;
        if (match === "pending") this.pending = text.slice(safe);
        else this.kind = match;
        this.visibleLength += safe;
        return text.slice(0, safe);
      }
      if (this.toolsExposedCount > 0) {
        this.plain = true;
        break;
      }
      cursor++;
    }
    this.visibleLength += text.length;
    return text;
  }

  inspect(text: string, toolCallCount: number): MarkupCheck {
    const leaked = Boolean(
      !toolCallCount &&
      this.kind &&
      (this.kind !== "dsml" ||
        /^\s*<\s*[|｜][\s|｜]*DSML[\s|｜]*(?:function_calls|calls|invoke)\b/iu.test(
          text.slice(this.visibleLength),
        )) &&
      (!this.toolsExposedCount || hasCallStructure(text.slice(this.visibleLength))),
    );
    const leadingCleanText = leaked ? text.slice(0, this.visibleLength).trim() : text;
    return {
      leaked,
      ...(leaked ? { kind: this.kind } : {}),
      leadingCleanText,
      hasSubstantiveCleanText: /[\p{L}\p{N}]/u.test(leadingCleanText),
    };
  }

  finish(text: string, toolCallCount: number): string {
    if (!this.kind) return this.pending;
    return this.inspect(text, toolCallCount).leaked ? "" : text.slice(this.visibleLength);
  }
}

export function detectRawToolMarkupLeak(input: {
  text: string;
  toolCallCount: number;
  toolsExposedCount: number;
}): MarkupCheck {
  const guard = new RawToolMarkupGuard(input.toolsExposedCount);
  if (!input.toolCallCount && input.text.includes("<")) guard.push(input.text);
  return guard.inspect(input.text, input.toolCallCount);
}
