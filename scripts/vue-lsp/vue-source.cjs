const { parse, NodeTypes } = require("@vue/compiler-dom");

// 使用原始 loc 切片，Vue 的 value.content 会折叠空白或解码实体，不能直接用来计算列号。
function vueSource(text) {
  const root = parse(text, { parseMode: "sfc", onError: () => {} });
  const classes = [];
  const styles = [];
  function visit(node) {
    if (node.type !== NodeTypes.ELEMENT) return;
    for (const prop of node.props) {
      if (prop.type !== NodeTypes.ATTRIBUTE || prop.name !== "class" || !prop.value) continue;
      const { start, source } = prop.value.loc;
      const quoted = /^["']/.test(source);
      const value = quoted ? source.slice(1, -1) : source;
      const offset = start.offset + Number(quoted);
      classes.push(
        Array.from(value.matchAll(/\S+/gu), (match) => ({
          name: match[0],
          at: offset + match.index,
        })),
      );
    }
    for (const child of node.children) visit(child);
  }
  for (const block of root.children) {
    if (block.type !== NodeTypes.ELEMENT) continue;
    const attr = (name) => block.props.find((prop) => prop.name === name);
    if (attr("src")) continue;
    const lang = attr("lang")?.value?.content?.toLowerCase();
    if (block.tag === "template" && (!lang || lang === "html")) visit(block);
    if (block.tag !== "style") continue;
    const content = block.children[0]?.loc;
    if (!content || (lang && !["css", "scss", "less"].includes(lang))) continue;
    styles.push({
      start: content.start.offset,
      end: content.end.offset,
      text: content.source,
      language: lang || "css",
      scoped: Boolean(attr("scoped")),
      module: Boolean(attr("module")),
    });
  }
  return { root, classes, styles };
}
module.exports = vueSource;
