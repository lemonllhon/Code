export interface VueAttr {
  name: string;
  nameStart: number;
  value?: string;
  valueStart: number;
  valueEnd: number;
}

export interface VueSfcBlock {
  tag: string;
  attrs: VueAttr[];
  openStart: number;
  bodyStart: number;
  bodyEnd: number;
  closeEnd: number;
}

export function skipVueWs(text: string, pos: number): number {
  while (pos < text.length && /\s/u.test(text[pos]!)) pos++;
  return pos;
}

export function getVueAttr(attrs: readonly VueAttr[], name: string): VueAttr | undefined {
  return attrs.find((a) => a.name === name);
}

export function parseVueOpenTag(
  text: string,
  start: number,
): {
  tag: string;
  attrs: VueAttr[];
  selfClosing: boolean;
  end: number;
} | null {
  if (text[start] !== "<") return null;
  const tagMatch = /^([A-Za-z][A-Za-z0-9:-]*)/u.exec(text.slice(start + 1));
  if (!tagMatch) return null;
  const tag = tagMatch[1]!.toLowerCase();
  let cur = start + 1 + tagMatch[1]!.length;
  const attrs: VueAttr[] = [];

  while (cur < text.length) {
    cur = skipVueWs(text, cur);
    if (cur >= text.length) return null;
    if (text[cur] === ">") {
      return { tag, attrs, selfClosing: false, end: cur + 1 };
    }
    if (text[cur] === "/" && text[cur + 1] === ">") {
      return { tag, attrs, selfClosing: true, end: cur + 2 };
    }
    const nameStart = cur;
    while (cur < text.length && !/[\s=/>]/u.test(text[cur]!)) cur++;
    if (cur === nameStart) {
      cur++;
      continue;
    }
    const name = text.slice(nameStart, cur).toLowerCase();
    cur = skipVueWs(text, cur);
    if (text[cur] !== "=") {
      attrs.push({ name, nameStart, valueStart: cur, valueEnd: cur });
      continue;
    }
    cur = skipVueWs(text, cur + 1);
    const quote = text[cur];
    if (quote === '"' || quote === "'") {
      const valueStart = cur + 1;
      const close = text.indexOf(quote, valueStart);
      if (close < 0) return null;
      attrs.push({
        name,
        nameStart,
        value: text.slice(valueStart, close),
        valueStart,
        valueEnd: close,
      });
      cur = close + 1;
    } else {
      const valueStart = cur;
      while (cur < text.length && !/[\s>]/u.test(text[cur]!)) cur++;
      attrs.push({
        name,
        nameStart,
        value: text.slice(valueStart, cur),
        valueStart,
        valueEnd: cur,
      });
    }
  }
  return null;
}

function findCloseTag(
  text: string,
  from: number,
  tagName: string,
): { start: number; end: number } | null {
  const re = new RegExp(`</${tagName}\\s*>`, "gi");
  re.lastIndex = from;
  const match = re.exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

function findMatchingTemplateClose(
  text: string,
  from: number,
): { start: number; end: number } | null {
  let depth = 1;
  let cur = from;
  while (cur < text.length) {
    if (text.startsWith("<!--", cur)) {
      const cEnd = text.indexOf("-->", cur + 4);
      cur = cEnd < 0 ? text.length : cEnd + 3;
      continue;
    }
    if (text.startsWith("</", cur)) {
      const m = /^<\/([A-Za-z][A-Za-z0-9:-]*)\s*>/u.exec(text.slice(cur));
      if (m) {
        if (m[1]!.toLowerCase() === "template") {
          depth--;
          if (depth === 0) return { start: cur, end: cur + m[0].length };
        }
        cur += m[0].length;
        continue;
      }
    }
    if (text[cur] === "<" && /[A-Za-z]/u.test(text[cur + 1] ?? "")) {
      const open = parseVueOpenTag(text, cur);
      if (open) {
        if (open.tag === "template" && !open.selfClosing) depth++;
        cur = open.end;
        continue;
      }
    }
    cur++;
  }
  return null;
}

/**
 * 根因：此前使用 `<script...>` 正则与 `\bsrc\s*=` 匹配 Vue 块，导致 `data-src` 被误判成外部脚本且 `</script >` 尾随空白跳过检查。
 * 修复依据：按 HTML/SFC 标签和属性词法逐块扫描，准确区分属性名并完整匹配结束标签尾随空白与嵌套模板标签。
 */
export function parseVueSfc(text: string): {
  blocks: VueSfcBlock[];
  commentRanges: Array<{ start: number; end: number }>;
  malformed: boolean;
} {
  const blocks: VueSfcBlock[] = [];
  const commentRanges: Array<{ start: number; end: number }> = [];
  let cur = 0;
  let malformed = false;

  while (cur < text.length) {
    cur = skipVueWs(text, cur);
    if (cur >= text.length) break;
    if (text.startsWith("<!--", cur)) {
      const end = text.indexOf("-->", cur + 4);
      const commentEnd = end < 0 ? text.length : end + 3;
      commentRanges.push({ start: cur, end: commentEnd });
      cur = commentEnd;
      continue;
    }
    if (text[cur] !== "<") {
      cur++;
      continue;
    }
    const open = parseVueOpenTag(text, cur);
    if (!open) {
      malformed = true;
      break;
    }
    if (open.selfClosing) {
      blocks.push({
        tag: open.tag,
        attrs: open.attrs,
        openStart: cur,
        bodyStart: open.end,
        bodyEnd: open.end,
        closeEnd: open.end,
      });
      cur = open.end;
      continue;
    }
    const close =
      open.tag === "template"
        ? findMatchingTemplateClose(text, open.end)
        : findCloseTag(text, open.end, open.tag);
    if (!close) {
      malformed = true;
      break;
    }
    blocks.push({
      tag: open.tag,
      attrs: open.attrs,
      openStart: cur,
      bodyStart: open.end,
      bodyEnd: close.start,
      closeEnd: close.end,
    });
    cur = close.end;
  }
  return { blocks, commentRanges, malformed };
}

export function projectVueScript(text: string): {
  projected: string;
  ranges: Array<{ start: number; end: number }>;
  jsx: boolean;
} {
  const { blocks } = parseVueSfc(text);
  const ranges: Array<{ start: number; end: number }> = [];
  let jsx = false;
  for (const block of blocks) {
    if (block.tag !== "script" || getVueAttr(block.attrs, "src")) continue;
    const lang = getVueAttr(block.attrs, "lang")?.value?.toLowerCase();
    if (lang === "jsx" || lang === "tsx") jsx = true;
    ranges.push({ start: block.bodyStart, end: block.bodyEnd });
  }
  let cursor = 0;
  let projected = "";
  for (const range of ranges) {
    projected += text.slice(cursor, range.start).replace(/[^\r\n]/g, " ");
    projected += text.slice(range.start, range.end);
    cursor = range.end;
  }
  projected += text.slice(cursor).replace(/[^\r\n]/g, " ");
  return { projected, ranges, jsx };
}

export const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

export function splitForExpression(expr: string): { lhsLen: number; rhsStart: number } | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < expr.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && /\s/u.test(ch)) {
      const m = /^\s+(in|of)\s+/u.exec(expr.slice(i));
      if (m) return { lhsLen: i, rhsStart: i + m[0].length };
    }
  }
  return null;
}

export function isWrappedInBalancedParens(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) return false;
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0 && i < trimmed.length - 1) return false;
    }
  }
  return depth === 0;
}
