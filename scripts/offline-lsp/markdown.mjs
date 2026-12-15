import { lexer } from "marked";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";

function label(tokens) {
  return tokens
    .map((token) =>
      token.tokens ? label(token.tokens) : token.type === "html" ? "" : (token.text ?? ""),
    )
    .join("");
}

function index(doc) {
  const text = doc.text.replace(/\r\n?/g, "\n");
  const { rangeAt, offsetAt } = createLineIndex(text);
  const headings = new Map();
  const links = [];
  function visit(tokens, offset) {
    for (const token of tokens) {
      const start = text.indexOf(token.raw, offset);
      if (start < 0) continue;
      offset = start + token.raw.length;
      if (token.type === "heading") {
        const name = label(token.tokens).trim();
        const base = name
          .toLowerCase()
          .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
          .replace(/ /g, "-");
        let slug = base;
        let suffix = 0;
        while (headings.has(slug)) slug = base + "-" + ++suffix;
        const range = rangeAt(start, start + token.raw.trimEnd().length);
        headings.set(slug, { name: name || "#", kind: 15, range, selectionRange: range });
      }
      if (token.type === "link")
        links.push({ href: token.href, range: rangeAt(start, offset), start, end: offset });
      if (token.tokens) visit(token.tokens, start);
      if (token.items) visit(token.items, start);
    }
  }
  visit(lexer(text), 0);
  return { headings, links, offsetAt };
}

async function resolve(doc, ctx, href, cache) {
  if (/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(href)) return null;
  const [raw, fragment = ""] = href.split("#");
  let path, slug;
  try {
    path = decodeURIComponent(raw.split("?")[0]);
    slug = decodeURIComponent(fragment);
  } catch {
    return undefined;
  }
  if (!cache.has(path)) {
    if (cache.size > 32) return null;
    const target = await readRelative(doc, ctx, path);
    cache.set(path, target && { doc: target });
  }
  const entry = cache.get(path);
  if (!entry) return undefined;
  const uri = entry.doc.uri;
  if (slug && (!path || /\.(?:md|markdown)$/i.test(path))) {
    entry.headings ??= index(entry.doc).headings;
    const heading = entry.headings.get(slug);
    return heading && { uri, range: heading.selectionRange };
  }
  const start = { line: 0, character: 0 };
  return { uri, range: { start, end: start } };
}

export default {
  documentSymbols(doc) {
    return [...index(doc).headings.values()];
  },
  async diagnostics(doc, ctx) {
    const { links, headings } = index(doc);
    const cache = new Map([["", { doc, headings }]]);
    const issues = [];
    for (const { href, range } of links) {
      if ((await resolve(doc, ctx, href, cache)) === undefined)
        issues.push({
          range,
          severity: 2,
          source: "markdown",
          message: "Unresolved link: " + href,
        });
    }
    return issues;
  },
  async definition(doc, position, ctx) {
    const { links, headings, offsetAt } = index(doc);
    const at = offsetAt(position);
    const link = links.find(({ start, end }) => start <= at && at < end);
    if (link) return resolve(doc, ctx, link.href, new Map([["", { doc, headings }]]));
  },
};
