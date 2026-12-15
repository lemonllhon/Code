import { service } from "./catalog.mjs";
import { TextDocument } from "vscode-languageserver-textdocument";
import { parse } from "smol-toml";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";

function fields(doc) {
  const { rangeAt, starts } = createLineIndex(doc.text);
  const symbols = [];
  let table;
  let quote;
  for (const [line, text] of doc.text.split(/\r?\n/).entries()) {
    const multiline = quote;
    for (const match of text.matchAll(/"""|'''|"(?:\\.|[^"\\])*"|'[^']*'|#/g)) {
      if (quote) {
        if (match[0] === quote) quote = undefined;
      } else if (match[0] === "#") break;
      else if (match[0] === '"""' || match[0] === "'''") quote = match[0];
    }
    if (multiline) continue;
    const header = /^\s*\[{1,2}(.+?)\]{1,2}\s*(?:#.*)?$/.exec(text);
    const key = /^\s*((?:"[^"]*"|'[^']*'|[\w-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[\w-]+))*)\s*=/.exec(
      text,
    );
    const name = (header || key)?.[1];
    if (!name) continue;
    const start = starts[line] + text.indexOf(name);
    const symbol = {
      name,
      kind: header ? 3 : 20,
      range: rangeAt(starts[line], starts[line] + text.length),
      selectionRange: rangeAt(start, start + name.length),
    };
    if (header) {
      table = symbol;
      table.children = [];
      symbols.push(table);
    } else if (table) {
      table.children.push(symbol);
      table.range.end = symbol.range.end;
    } else symbols.push(symbol);
  }
  return symbols;
}

// 用等价 JSON 的 AST 路径回查 TOML 键，数组成员回落到所属声明。
async function validate(doc, data) {
  const file = TextDocument.create(doc.uri, "json", doc.version, JSON.stringify(data));
  const tree = service.parseJSONDocument(file);
  const issues = await service.doValidation(file, tree);
  if (!issues.length) return [];
  const positions = new Map();
  function index(symbols, parent = "") {
    for (const symbol of symbols) {
      const key = parent + symbol.name.replace(/["']/g, "").replace(/\s*\.\s*/g, ".");
      positions.set(key, symbol.selectionRange);
      if (symbol.children) index(symbol.children, key + ".");
    }
  }
  index(fields(doc));
  const first = createLineIndex(doc.text).rangeAt(0);
  return issues.map((issue) => {
    const path = [];
    for (
      let node = tree.getNodeFromOffset(file.offsetAt(issue.range.start));
      node;
      node = node.parent
    ) {
      if (node.type === "property") path.unshift(node.keyNode.value);
    }
    while (path.length && !positions.has(path.join("."))) path.pop();
    return { ...issue, source: "toml", range: positions.get(path.join(".")) ?? first };
  });
}
export default {
  documentSymbols: fields,
  diagnostics(doc) {
    let data;
    try {
      data = parse(doc.text);
    } catch (error) {
      const { starts, rangeAt } = createLineIndex(doc.text);
      const offset = (starts[error.line - 1] ?? 0) + (error.column ?? 1) - 1;
      return [
        { range: rangeAt(offset, offset + 1), severity: 1, source: "toml", message: error.message },
      ];
    }
    return /\/(?:Cargo|pyproject)\.toml$/i.test(doc.uri) ? validate(doc, data) : [];
  },
};
