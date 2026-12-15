import { isAlias, isMap, isPair, isScalar, isSeq, parseAllDocuments } from "yaml";
import {
  createLineIndex,
  safeSymbolName,
  startStdioLspServer,
  walkWorkspaceFiles,
} from "./stdio-rpc.mjs";

const YAML_EXTENSIONS = new Set([".yaml", ".yml"]);
const MAX_SYMBOL_DEPTH = 14;

const KIND = {
  Module: 2,
  Property: 7,
  Field: 8,
  String: 15,
  Number: 16,
  Boolean: 17,
  Array: 18,
  Object: 19,
  Key: 20,
  Null: 21,
};

function nodeSpan(node, textLength) {
  const range = node?.range;
  if (!Array.isArray(range) || typeof range[0] !== "number") return [0, 0];
  const start = Math.max(0, Math.min(textLength, range[0]));
  const end = Math.max(
    start,
    Math.min(textLength, typeof range[1] === "number" ? range[1] : start),
  );
  return [start, end];
}

const MAVEN_PLACEHOLDER_PATTERN = /@([A-Za-z0-9_.-]+)@/gu;

function scalarKindAndPreview(node, rawText, sanitizedText) {
  if (isAlias(node)) return { kind: KIND.Key, type: "alias", preview: `*${node.source}` };
  if (isMap(node)) return { kind: KIND.Object, type: "mapping", preview: `{${node.items.length}}` };
  if (isSeq(node)) return { kind: KIND.Array, type: "sequence", preview: `[${node.items.length}]` };
  if (!isScalar(node)) return { kind: KIND.Field, type: "value", preview: "" };
  const [s, e] = rawText ? nodeSpan(node, rawText.length) : [0, 0];
  const hasMavenToken =
    rawText && sanitizedText && e > s && rawText.slice(s, e) !== sanitizedText.slice(s, e);
  const val = hasMavenToken
    ? rawText
        .slice(s, e)
        .trim()
        .replace(/^(['"])([\s\S]*)\1$/u, "$2")
    : node.value;
  if (val === null || val === undefined) return { kind: KIND.Null, type: "null", preview: "null" };
  if (typeof val === "boolean")
    return { kind: KIND.Boolean, type: "boolean", preview: String(val) };
  if (typeof val === "number") return { kind: KIND.Number, type: "number", preview: String(val) };
  const str = String(val).replace(/\s+/gu, " ").trim();
  return {
    kind: KIND.String,
    type: "string",
    preview: str.length > 48 ? `${str.slice(0, 45)}...` : str,
  };
}

function sequenceItemLabel(item, index) {
  if (isMap(item)) {
    for (const candidate of ["id", "name", "key", "path", "uri", "serviceId"]) {
      for (const pair of item.items) {
        if (isPair(pair) && isScalar(pair.key) && String(pair.key.value) === candidate) {
          if (isScalar(pair.value) && pair.value.value != null && String(pair.value.value).trim()) {
            return safeSymbolName(`[${index}] ${String(pair.value.value).trim()}`, `[${index}]`);
          }
        }
      }
    }
  } else if (isScalar(item) && item.value != null && String(item.value).trim()) {
    return safeSymbolName(`[${index}] ${String(item.value).trim().slice(0, 40)}`, `[${index}]`);
  }
  return `[${index}]`;
}

function analyzeYaml(text) {
  const lines = createLineIndex(text);
  // 兼容 Spring Boot / Maven 资源过滤占位符（如 name: @artifactId@）：等长替换以保持 1:1 UTF-16 行列区间，单侧非法 @ 仍原样报错。
  const sanitizedText = text.replace(MAVEN_PLACEHOLDER_PATTERN, "_$1_");
  const docs = parseAllDocuments(sanitizedText, {
    keepSourceTokens: true,
    uniqueKeys: true,
    strict: true,
  });
  const diagnostics = [];
  const anchors = new Map();
  const placeholders = [];
  let documentIndex = 0;
  // 同一流内可以重复声明锚点。别名只绑定本篇文档中已遇到的最近声明。
  const bindings = new Map();
  const aliases = [];
  const keyEntries = [];
  const hoverNodes = [];

  for (const doc of docs) {
    for (const err of doc.errors) {
      const [s, e] = Array.isArray(err.pos) ? err.pos : [0, 0];
      diagnostics.push({
        range: lines.rangeAt(s, e),
        severity: 1,
        source: "yaml",
        code: String(err.code ?? "YAML_PARSE_ERROR"),
        message: String(err.message ?? "Invalid YAML syntax").split("\n")[0],
      });
    }
    for (const warn of doc.warnings) {
      const [s, e] = Array.isArray(warn.pos) ? warn.pos : [0, 0];
      diagnostics.push({
        range: lines.rangeAt(s, e),
        severity: 2,
        source: "yaml",
        code: String(warn.code ?? "YAML_WARNING"),
        message: String(warn.message ?? "YAML warning").split("\n")[0],
      });
    }
  }

  function recordAnchor(anchorName, searchFrom, fallbackStart, fallbackEnd, meta) {
    const token = `&${anchorName}`;
    const idx = text.indexOf(token, Math.max(0, searchFrom));
    const as = idx >= 0 && idx <= fallbackEnd ? idx : fallbackStart;
    const ae =
      idx >= 0 && idx <= fallbackEnd
        ? idx + token.length
        : Math.min(fallbackEnd, fallbackStart + token.length);
    const id = anchors.size + 1;
    bindings.set(anchorName, id);
    anchors.set(id, {
      name: anchorName,
      range: lines.rangeAt(as, ae),
      fullRange: lines.rangeAt(fallbackStart, fallbackEnd),
      type: meta.type,
      preview: meta.preview,
    });
  }

  function buildSymbols(node, pathParts, depth, searchAnchorFrom = 0) {
    if (!node || depth > MAX_SYMBOL_DEPTH) return [];
    if (node.anchor) {
      const [s, e] = nodeSpan(node, text.length);
      recordAnchor(
        node.anchor,
        searchAnchorFrom,
        s,
        e,
        scalarKindAndPreview(node, text, sanitizedText),
      );
    }
    if (isScalar(node)) {
      const [start, end] = nodeSpan(node, text.length);
      for (const match of text.slice(start, end).matchAll(/\$\{([\w.-]+)(?=[:}])/gu)) {
        const keyStart = start + match.index + 2;
        placeholders.push({
          documentIndex,
          dotted: match[1],
          keyStart,
          keyEnd: keyStart + match[1].length,
          selectionRange: lines.rangeAt(keyStart, keyStart + match[1].length),
        });
      }
    }
    if (isAlias(node)) {
      const [s, e] = nodeSpan(node, text.length);
      aliases.push({
        name: bindings.get(node.source),
        start: s,
        end: e,
        range: lines.rangeAt(s, e),
        path: pathParts.join("."),
      });
      return [];
    }
    if (isMap(node)) {
      const items = [];
      for (const pair of node.items) {
        if (!isPair(pair) || !pair.key) continue;
        if (pair.key.anchor) {
          const [ks, ke] = nodeSpan(pair.key, text.length);
          anchors.set(pair.key.anchor, {
            name: pair.key.anchor,
            range: lines.rangeAt(ks, ke),
            fullRange: lines.rangeAt(ks, ke),
            type: "key",
            preview: isScalar(pair.key) ? String(pair.key.value ?? "") : "",
          });
        }
        const rawKey = isScalar(pair.key) ? String(pair.key.value ?? "null") : "key";
        const name = safeSymbolName(rawKey, "key");
        const nextPath = [...pathParts, rawKey];
        const [ks, ke] = nodeSpan(pair.key, text.length);
        const [, ve] = pair.value ? nodeSpan(pair.value, text.length) : [ks, ke];
        const fullEnd = Math.max(ke, ve);
        const selectionRange = lines.rangeAt(ks, ke);
        const fullRange = lines.rangeAt(ks, fullEnd);
        const meta = pair.value
          ? scalarKindAndPreview(pair.value, text, sanitizedText)
          : { kind: KIND.Null, type: "null", preview: "null" };
        const children = pair.value ? buildSymbols(pair.value, nextPath, depth + 1, ke) : [];
        const dotted = nextPath.join(".").replace(/\.\[/gu, "[");
        keyEntries.push({
          documentIndex,
          name,
          rawKey,
          dotted,
          kind: meta.kind,
          selectionRange,
          keyStart: ks,
          keyEnd: ke,
        });
        hoverNodes.push({
          start: ks,
          end: fullEnd,
          dotted,
          type: meta.type,
          preview: meta.preview,
          aliasTarget: isAlias(pair.value) ? bindings.get(pair.value.source) : undefined,
        });
        items.push({
          name,
          detail: meta.preview || undefined,
          kind: meta.kind,
          range: fullRange,
          selectionRange,
          ...(children.length > 0 ? { children } : {}),
        });
      }
      return items;
    }
    if (isSeq(node)) {
      const items = [];
      node.items.forEach((child, idx) => {
        if (!child) return;
        const [cs, ce] = nodeSpan(child, text.length);
        const label = sequenceItemLabel(child, idx);
        const nextPath = [...pathParts, `[${idx}]`];
        const meta = scalarKindAndPreview(child, text, sanitizedText);
        const children = buildSymbols(child, nextPath, depth + 1, cs);
        const range = lines.rangeAt(cs, ce);
        hoverNodes.push({
          start: cs,
          end: ce,
          dotted: nextPath.join(".").replace(/\.\[/gu, "["),
          type: meta.type,
          preview: meta.preview,
          aliasTarget: isAlias(child) ? bindings.get(child.source) : undefined,
        });
        items.push({
          name: label,
          detail: meta.preview || undefined,
          kind: meta.kind,
          range,
          selectionRange: range,
          ...(children.length > 0 ? { children } : {}),
        });
      });
      return items;
    }
    return [];
  }

  const symbols = [];
  docs.forEach((doc, idx) => {
    documentIndex = idx;
    bindings.clear();
    const docSymbols = buildSymbols(doc.contents, [], 0);
    if (docs.length === 1) {
      symbols.push(...docSymbols);
    } else if (doc.contents) {
      const [ds, de] = nodeSpan(doc.contents, text.length);
      const range = lines.rangeAt(ds, de);
      symbols.push({
        name: `Document ${idx + 1}`,
        kind: KIND.Module,
        range,
        selectionRange: range,
        children: docSymbols,
      });
    }
  });

  return { lines, diagnostics, symbols, anchors, aliases, placeholders, keyEntries, hoverNodes };
}

function findAnchorOrAliasAt(parsed, offset) {
  for (const alias of parsed.aliases) {
    if (offset >= alias.start && offset <= alias.end) return alias.name;
  }
  for (const [name, anchor] of parsed.anchors) {
    const s = parsed.lines.offsetAt(anchor.range.start);
    const e = parsed.lines.offsetAt(anchor.range.end);
    if (offset >= s && offset <= e) return name;
  }
  return undefined;
}

function keyLocations(doc, parsed, offset, refs) {
  const entries = [...parsed.keyEntries, ...parsed.placeholders];
  const key = entries.find((item) => offset >= item.keyStart && offset <= item.keyEnd);
  if (!key) return [];
  return (refs ? entries : parsed.keyEntries)
    .filter((item) => item.documentIndex === key.documentIndex && item.dotted === key.dotted)
    .map((item) => ({ uri: doc.uri, range: item.selectionRange }));
}

const cache = new Map();
function getParsed(doc) {
  const hit = cache.get(doc.uri);
  if (hit && hit.text === doc.text) return hit.parsed;
  const parsed = analyzeYaml(doc.text);
  if (cache.size > 64) cache.clear();
  cache.set(doc.uri, { text: doc.text, parsed });
  return parsed;
}

startStdioLspServer({
  onDocumentChanged(uri) {
    cache.delete(uri);
  },
  onDocumentClose(uri) {
    cache.delete(uri);
  },
  onWatchedFilesChanged() {
    cache.clear();
  },
  diagnostics(doc) {
    return getParsed(doc).diagnostics;
  },
  documentSymbols(doc) {
    return getParsed(doc).symbols;
  },
  hover(doc, position) {
    const parsed = getParsed(doc);
    const offset = parsed.lines.offsetAt(position);
    const anchorName = findAnchorOrAliasAt(parsed, offset);
    if (anchorName) {
      const target = parsed.anchors.get(anchorName);
      const detail = target
        ? ` (${target.type}${target.preview ? `: ${target.preview}` : ""})`
        : "";
      return {
        contents: { kind: "markdown", value: `YAML anchor \`&${target.name}\`${detail}` },
      };
    }
    let best;
    for (const node of parsed.hoverNodes) {
      if (offset >= node.start && offset <= node.end) {
        if (!best || node.end - node.start <= best.end - best.start) best = node;
      }
    }
    if (!best) return null;
    const aliasInfo =
      best.aliasTarget && parsed.anchors.has(best.aliasTarget)
        ? ` -> \`&${parsed.anchors.get(best.aliasTarget).name}\` (${parsed.anchors.get(best.aliasTarget).preview})`
        : "";
    const preview = best.preview ? `\n\nValue: \`${best.preview}\`${aliasInfo}` : "";
    return {
      contents: {
        kind: "markdown",
        value: `\`${best.dotted}\` — *${best.type}*${preview}`,
      },
    };
  },
  definition(doc, position) {
    const parsed = getParsed(doc);
    const offset = parsed.lines.offsetAt(position);
    const anchorName = findAnchorOrAliasAt(parsed, offset);
    if (anchorName && parsed.anchors.has(anchorName)) {
      return [{ uri: doc.uri, range: parsed.anchors.get(anchorName).range }];
    }
    return keyLocations(doc, parsed, offset, false);
  },
  references(doc, position) {
    const parsed = getParsed(doc);
    const offset = parsed.lines.offsetAt(position);
    const anchorName = findAnchorOrAliasAt(parsed, offset);
    if (anchorName) {
      const locations = [];
      if (parsed.anchors.has(anchorName)) {
        locations.push({ uri: doc.uri, range: parsed.anchors.get(anchorName).range });
      }
      for (const alias of parsed.aliases) {
        if (alias.name === anchorName) locations.push({ uri: doc.uri, range: alias.range });
      }
      return locations;
    }
    return keyLocations(doc, parsed, offset, true);
  },
  workspaceSymbols(query, ctx) {
    const needle = query.trim().toLowerCase();
    if (!needle || !ctx.workspaceRoot) return [];
    const files = walkWorkspaceFiles(ctx.workspaceRoot, YAML_EXTENSIONS);
    const matches = [];
    for (const file of files) {
      const activeText = ctx.openDocs.get(file.uri)?.text ?? file.text;
      const parsed = analyzeYaml(activeText);
      for (const entry of parsed.keyEntries) {
        const cleanDotted = safeSymbolName(entry.dotted.replace(/\.\[/gu, "["), entry.name);
        if (
          entry.name.toLowerCase().includes(needle) ||
          cleanDotted.toLowerCase().includes(needle)
        ) {
          matches.push({
            name: cleanDotted,
            kind: entry.kind,
            location: { uri: file.uri, range: entry.selectionRange },
          });
          if (matches.length >= 100) return matches;
        }
      }
    }
    return matches;
  },
});
