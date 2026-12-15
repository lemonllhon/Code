import { parse } from "unbash";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";

function analyze(doc) {
  const tree = parse(doc.text);
  const lines = createLineIndex(doc.text);
  const symbols = [];
  const sources = [];
  const calls = [];
  function declare(name, start, kind) {
    const range = lines.rangeAt(start, start + name.length);
    symbols.push({ name, kind, range, selectionRange: range });
  }
  function walk(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "Function") declare(node.name.text, node.name.pos, 12);
    if (node.type === "Assignment") declare(node.name, node.pos, 13);
    if (node.type === "Command" && node.name) {
      calls.push(node.name);
      if (["source", "."].includes(node.name.text)) {
        const word = node.suffix[0];
        const path = word?.text?.replace(/^(['"])(.*)\1$/, "$2");
        if (path && /^[\w./ -]+\.(?:sh|bash)$/.test(path)) sources.push({ path, word });
      }
    }
    for (const child of Object.values(node)) walk(child);
  }
  walk(tree);
  return { lines, symbols, sources, calls, errors: tree.errors ?? [] };
}
export default {
  documentSymbols(doc) {
    return analyze(doc).symbols;
  },
  diagnostics(doc) {
    const { errors, lines } = analyze(doc);
    return errors.map((error) => ({
      source: "unbash",
      severity: 1,
      message: error.message,
      range: lines.rangeAt(error.pos, error.pos + 1),
    }));
  },
  async definition(doc, pos, ctx) {
    const { lines, symbols, calls, sources } = analyze(doc);
    const offset = lines.offsetAt(pos);
    const at = (word) => word.pos <= offset && offset <= word.end;
    const call = calls.find(at);
    const variable = [...doc.text.matchAll(/\$\{?([a-zA-Z_]\w*)/g)].find(
      (m) => m.index <= offset && offset <= m.index + m[0].length,
    );
    const name = call?.text ?? variable?.[1];
    function match(symbol) {
      return symbol.name === name && symbol.kind === (call ? 12 : 13);
    }
    const local = symbols.findLast((s) => match(s) && lines.offsetAt(s.range.start) <= offset);
    for (const { path, word } of sources
      .filter((s) => s.word.pos <= offset)
      .slice(-12)
      .reverse()) {
      if (!at(word) && (!name || (local && lines.offsetAt(local.range.start) > word.pos))) break;
      const target = await readRelative(doc, ctx, path);
      if (!target) continue;
      if (at(word)) return { uri: target.uri, range: createLineIndex(target.text).rangeAt(0) };
      const symbol = analyze(target).symbols.findLast(match);
      if (symbol) return { uri: target.uri, range: symbol.range };
    }
    if (local) return { uri: doc.uri, range: local.range };
  },
};
