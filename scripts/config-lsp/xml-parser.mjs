import { createLineIndex } from "./stdio-rpc.mjs";
import {
  checkEntities,
  collectInterpolations,
  decodeEntities,
  extractMavenMetadata,
  XML_KIND,
} from "./xml-maven.mjs";

export { XML_KIND };

const NAME_CHAR_RE =
  /^[:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\-.0-9\u00B7]$/u;
const NAME_START_RE = /^[:A-Z_a-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D]$/u;

export function parseXmlDocument(text) {
  const lines = createLineIndex(text);
  const diagnostics = [];
  const roots = [];
  const stack = [];
  const allElements = [];
  const interpolations = [];
  const idDefs = new Map();
  const idRefs = [];
  let hasDoctype = false;
  let i = 0;
  const len = text.length;

  if (text.charCodeAt(0) === 0xfeff) i = 1;

  while (i < len) {
    const lt = text.indexOf("<", i);
    const textEnd = lt < 0 ? len : lt;
    if (textEnd > i) {
      const rawText = text.slice(i, textEnd);
      checkEntities(rawText, i, hasDoctype, lines, diagnostics);
      collectInterpolations(rawText, i, lines, interpolations);
      const top = stack.at(-1);
      if (top && top.children.length === 0) {
        top.rawText += rawText;
        if (top.textStart < 0 && rawText.trim()) top.textStart = i;
        if (rawText.trim()) top.textEnd = textEnd;
      }
    }
    if (lt < 0) break;
    i = lt;

    if (text.startsWith("<!--", i)) {
      const close = text.indexOf("-->", i + 4);
      if (close < 0) {
        diagnostics.push({
          range: lines.rangeAt(i, Math.min(len, i + 4)),
          severity: 1,
          source: "xml",
          code: "xml_unclosed_comment",
          message: "Unclosed XML comment.",
        });
        break;
      }
      i = close + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const close = text.indexOf("]]>", i + 9);
      if (close < 0) {
        diagnostics.push({
          range: lines.rangeAt(i, Math.min(len, i + 9)),
          severity: 1,
          source: "xml",
          code: "xml_unclosed_cdata",
          message: "Unclosed CDATA section.",
        });
        break;
      }
      const top = stack.at(-1);
      if (top) top.rawText += text.slice(i + 9, close);
      i = close + 3;
      continue;
    }
    if (text.startsWith("<?", i)) {
      const close = text.indexOf("?>", i + 2);
      if (close < 0) {
        diagnostics.push({
          range: lines.rangeAt(i, Math.min(len, i + 2)),
          severity: 1,
          source: "xml",
          code: "xml_unclosed_pi",
          message: "Unclosed XML processing instruction.",
        });
        break;
      }
      i = close + 2;
      continue;
    }
    if (text.startsWith("<!", i)) {
      if (/^<!DOCTYPE\b/iu.test(text.slice(i, i + 12))) hasDoctype = true;
      let depth = 1;
      let cursor = i + 2;
      let quote = "";
      while (cursor < len && depth > 0) {
        const ch = text[cursor];
        if (quote) {
          if (ch === quote) quote = "";
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === "<") depth++;
        else if (ch === ">") depth--;
        cursor++;
      }
      if (depth > 0) {
        diagnostics.push({
          range: lines.rangeAt(i, Math.min(len, i + 9)),
          severity: 1,
          source: "xml",
          code: "xml_unclosed_declaration",
          message: "Unclosed XML declaration or DOCTYPE.",
        });
        break;
      }
      i = cursor;
      continue;
    }

    if (text.startsWith("</", i)) {
      let cursor = i + 2;
      const nameStart = cursor;
      while (cursor < len && NAME_CHAR_RE.test(text[cursor])) cursor++;
      const closeName = text.slice(nameStart, cursor);
      while (cursor < len && /\s/u.test(text[cursor])) cursor++;
      const gt = text.indexOf(">", cursor);
      const closeEnd = gt < 0 ? len : gt + 1;
      if (!closeName || gt < 0 || gt !== cursor) {
        diagnostics.push({
          range: lines.rangeAt(i, closeEnd),
          severity: 1,
          source: "xml",
          code: "xml_malformed_close_tag",
          message: `Malformed closing tag '</${closeName || ""}>'.`,
        });
      }
      const top = stack.at(-1);
      if (!top) {
        diagnostics.push({
          range: lines.rangeAt(i, closeEnd),
          severity: 1,
          source: "xml",
          code: "xml_unexpected_close",
          message: `Unexpected closing tag '</${closeName}>' with no matching open element.`,
        });
      } else if (top.tag === closeName) {
        stack.pop();
        top.endOffset = closeEnd;
      } else {
        const matchIdx = stack.findLastIndex((el) => el.tag === closeName);
        diagnostics.push({
          range: lines.rangeAt(i, closeEnd),
          severity: 1,
          source: "xml",
          code: "xml_tag_mismatch",
          message: `Expected closing tag '</${top.tag}>' but found '</${closeName}>'.`,
        });
        if (matchIdx >= 0) {
          while (stack.length > matchIdx) {
            const popped = stack.pop();
            popped.endOffset = closeEnd;
          }
        }
      }
      i = closeEnd;
      continue;
    }

    let cursor = i + 1;
    const nameStart = cursor;
    if (cursor < len && NAME_START_RE.test(text[cursor])) {
      cursor++;
      while (cursor < len && NAME_CHAR_RE.test(text[cursor])) cursor++;
    }
    const tag = text.slice(nameStart, cursor);
    if (!tag) {
      diagnostics.push({
        range: lines.rangeAt(i, Math.min(len, i + 2)),
        severity: 1,
        source: "xml",
        code: "xml_malformed_open_tag",
        message: "Expected element name after '<'.",
      });
      i += 1;
      continue;
    }

    const attrs = new Map();
    let selfClosing = false;
    let tagClosed = false;
    while (cursor < len) {
      while (cursor < len && /\s/u.test(text[cursor])) cursor++;
      if (cursor >= len) break;
      if (text.startsWith("/>", cursor)) {
        selfClosing = true;
        tagClosed = true;
        cursor += 2;
        break;
      }
      if (text[cursor] === ">") {
        tagClosed = true;
        cursor += 1;
        break;
      }
      const attrStart = cursor;
      if (NAME_START_RE.test(text[cursor])) {
        cursor++;
        while (cursor < len && NAME_CHAR_RE.test(text[cursor])) cursor++;
      }
      const attrName = text.slice(attrStart, cursor);
      if (!attrName) {
        diagnostics.push({
          range: lines.rangeAt(cursor, cursor + 1),
          severity: 1,
          source: "xml",
          code: "xml_malformed_attribute",
          message: `Unexpected character '${text[cursor]}' inside '<${tag}>'.`,
        });
        cursor++;
        continue;
      }
      const attrNameEnd = cursor;
      while (cursor < len && /\s/u.test(text[cursor])) cursor++;
      if (text[cursor] !== "=") {
        diagnostics.push({
          range: lines.rangeAt(attrStart, attrNameEnd),
          severity: 1,
          source: "xml",
          code: "xml_missing_attr_equals",
          message: `Attribute '${attrName}' must be followed by '=' and a quoted value.`,
        });
        continue;
      }
      cursor++;
      while (cursor < len && /\s/u.test(text[cursor])) cursor++;
      const quote = text[cursor];
      if (quote !== '"' && quote !== "'") {
        diagnostics.push({
          range: lines.rangeAt(attrStart, Math.min(len, cursor + 1)),
          severity: 1,
          source: "xml",
          code: "xml_unquoted_attr",
          message: `Attribute '${attrName}' value must be enclosed in quotes.`,
        });
        continue;
      }
      const valStart = cursor + 1;
      const valClose = text.indexOf(quote, valStart);
      if (valClose < 0) {
        diagnostics.push({
          range: lines.rangeAt(attrStart, len),
          severity: 1,
          source: "xml",
          code: "xml_unclosed_attr_quote",
          message: `Unclosed attribute value for '${attrName}'.`,
        });
        cursor = len;
        break;
      }
      const rawVal = text.slice(valStart, valClose);
      checkEntities(rawVal, valStart, hasDoctype, lines, diagnostics);
      collectInterpolations(rawVal, valStart, lines, interpolations);
      if (attrs.has(attrName)) {
        diagnostics.push({
          range: lines.rangeAt(attrStart, attrNameEnd),
          severity: 1,
          source: "xml",
          code: "xml_duplicate_attribute",
          message: `Duplicate attribute '${attrName}' on '<${tag}>'.`,
        });
      } else {
        const value = decodeEntities(rawVal);
        const entry = {
          name: attrName,
          value,
          nameStart: attrStart,
          nameEnd: attrNameEnd,
          valStart,
          valEnd: valClose,
          valRange: lines.rangeAt(valStart, valClose),
        };
        attrs.set(attrName, entry);
        if (attrName === "id" && value.trim()) {
          idDefs.set(value.trim(), { tag, id: value.trim(), range: entry.valRange });
        } else if (
          (attrName === "refid" || attrName === "resultMap" || attrName === "ref") &&
          value.trim()
        ) {
          idRefs.push({
            target: value.trim(),
            start: valStart,
            end: valClose,
            range: entry.valRange,
          });
        }
      }
      cursor = valClose + 1;
    }

    if (!tagClosed) {
      diagnostics.push({
        range: lines.rangeAt(nameStart, nameStart + tag.length),
        severity: 1,
        source: "xml",
        code: "xml_unclosed_start_tag",
        message: `Unclosed start tag '<${tag}>'.`,
      });
    }

    const parent = stack.at(-1);
    const element = {
      tag,
      parent,
      path: parent ? [...parent.path, tag] : [tag],
      startOffset: i,
      openEndOffset: cursor,
      endOffset: cursor,
      nameStart,
      nameEnd: nameStart + tag.length,
      attrs,
      children: [],
      rawText: "",
      textStart: -1,
      textEnd: -1,
    };
    allElements.push(element);
    if (parent) parent.children.push(element);
    else roots.push(element);
    if (!selfClosing && tagClosed) stack.push(element);
    i = cursor;
  }

  for (let s = stack.length - 1; s >= 0; s--) {
    const unclosed = stack[s];
    unclosed.endOffset = len;
    diagnostics.push({
      range: lines.rangeAt(unclosed.nameStart, unclosed.nameEnd),
      severity: 1,
      source: "xml",
      code: "xml_unclosed_tag",
      message: `Element '<${unclosed.tag}>' was not closed.`,
    });
  }

  const { mavenProperties, mavenModules } = extractMavenMetadata(allElements, lines, diagnostics);
  return {
    lines,
    diagnostics,
    roots,
    allElements,
    interpolations,
    mavenProperties,
    mavenModules,
    idDefs,
    idRefs,
  };
}
