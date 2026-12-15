const ts = require("typescript");
const { relative } = require("node:path");
function componentAt(root, offset) {
  const { parseExpression } = require("@babel/parser");
  function visit(node) {
    if (!node.tag || offset < node.loc.start.offset || offset >= node.loc.end.offset) return;
    const start = node.loc.start.offset + 1;
    if (offset >= start && offset < start + node.tag.length && /^[A-Z]|-/.test(node.tag))
      return node.tag;
    if (node.tag === "component") {
      for (const prop of node.props) {
        if (
          prop.name === "is" &&
          prop.value &&
          prop.loc.start.offset <= offset &&
          offset < prop.loc.end.offset
        )
          return prop.value.content;
        if (prop.name !== "bind" || prop.arg?.content !== "is" || !prop.exp) continue;
        const pos = offset - prop.exp.loc.start.offset;
        if (pos < 0 || pos >= prop.exp.loc.source.length) continue;
        try {
          let expr = parseExpression(prop.exp.loc.source);
          while (expr.type === "ConditionalExpression")
            expr = pos >= expr.alternate.start ? expr.alternate : expr.consequent;
          if (expr.type === "StringLiteral" && pos >= expr.start && pos < expr.end)
            return expr.value;
        } catch {
          return;
        }
      }
    }
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
  }
  for (const child of root.children)
    if (child.tag === "template") {
      const name = visit(child);
      if (name && /^[a-zA-Z][\w-]{0,99}$/.test(name)) return name;
    }
}
async function componentCandidates(doc, root, position) {
  const offset = ts.computeLineStarts(doc.text)[position.line] + position.character;
  const name = componentAt(root, offset);
  if (!name) return [];
  const { readRelative } = require("./vue-styles.cjs");
  const ctx = { workspaceRoot: process.cwd() };
  const { dirname, join } = require("node:path");
  const base = dirname(doc.file);
  const output = [];
  const seen = new Set();
  const pascal = name.replace(/(?:^|-)(\w)/g, (_, c) => c.toUpperCase());
  const folders = new Set([
    base,
    join(base, "components"),
    join(ctx.workspaceRoot, "components"),
    join(ctx.workspaceRoot, "src", "components"),
  ]);
  for (const folder of folders) {
    for (const file of new Set([name, pascal])) {
      const target = await readRelative(doc, ctx, relative(base, join(folder, file + ".vue")));
      if (!target || seen.has(target.uri) || target.uri === doc.uri) continue;
      seen.add(target.uri);
      const start = { line: 0, character: 0 };
      output.push({ uri: target.uri, range: { start, end: start } });
    }
  }
  return output;
}
module.exports = componentCandidates;
