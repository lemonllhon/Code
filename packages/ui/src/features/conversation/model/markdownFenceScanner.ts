const FENCE_LINE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

interface FenceState {
  marker: "`" | "~";
  length: number;
}

function nextFenceState(line: string, current: FenceState | null): FenceState | null {
  const match = FENCE_LINE_RE.exec(line);
  if (!match) return current;
  const run = match[1]!;
  const marker = run[0] as "`" | "~";
  const suffix = match[2] ?? "";
  if (current) {
    if (current.marker === marker && run.length >= current.length && suffix.trim() === "") {
      return null;
    }
    return current;
  }
  if (marker === "`" && suffix.includes("`")) return null;
  return { marker, length: run.length };
}

function stripRawHtmlBlocksLinear(text: string): string {
  const lower = text.toLowerCase();
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "<") {
      if (lower.startsWith("<!--", i)) {
        const close = lower.indexOf("-->", i + 4);
        i = close >= 0 ? close + 3 : text.length;
        continue;
      }
      const tag = lower.startsWith("<script", i)
        ? "script"
        : lower.startsWith("<style", i)
          ? "style"
          : null;
      if (tag) {
        const afterName = lower[i + 1 + tag.length];
        if (
          afterName === undefined ||
          afterName === ">" ||
          afterName === "/" ||
          /\s/u.test(afterName)
        ) {
          const openEnd = lower.indexOf(">", i + 1 + tag.length);
          if (openEnd < 0) {
            i = text.length;
            continue;
          }
          if (text[openEnd - 1] === "/") {
            i = openEnd + 1;
            continue;
          }
          const closeTag = `</${tag}`;
          const closeStart = lower.indexOf(closeTag, openEnd + 1);
          if (closeStart < 0) {
            i = text.length;
            continue;
          }
          const closeEnd = lower.indexOf(">", closeStart + closeTag.length);
          i = closeEnd >= 0 ? closeEnd + 1 : text.length;
          continue;
        }
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/**
 * 单遍 O(n) 围栏感知 Markdown 净化器（magpie 0f39b02bc / #10223）：
 * 仅在 CommonMark 长度匹配的代码围栏（3+ 反引号或波浪线）之外剥离 `<script>`、`<style>` 与 HTML 注释，
 * 完整保留代码块内的 HTML/脚本示例，且无正则回溯风险。
 */
export function stripHtmlOutsideMarkdownFences(markdown: string): string {
  if (!markdown || !markdown.includes("<")) return markdown;
  const lines = markdown.split("\n");
  const out: string[] = [];
  let proseBuffer: string[] = [];
  let fence: FenceState | null = null;

  const flushProse = (): void => {
    if (proseBuffer.length === 0) return;
    out.push(stripRawHtmlBlocksLinear(proseBuffer.join("\n")));
    proseBuffer = [];
  };

  for (const line of lines) {
    const next = nextFenceState(line, fence);
    if (!fence && next) {
      flushProse();
      fence = next;
      out.push(line);
      continue;
    }
    if (fence) {
      out.push(line);
      fence = next;
      continue;
    }
    proseBuffer.push(line);
  }
  flushProse();
  return out.join("\n");
}
