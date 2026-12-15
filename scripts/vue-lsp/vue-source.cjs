const {
  bindings,
  literalClasses,
  styleImports,
  resolveTypes,
  setupBindings,
  collectTypes,
} = require("./class-bindings.cjs");
const { parse, NodeTypes } = require("@vue/compiler-dom");

// 使用原始 loc 切片，Vue 的 value.content 会折叠空白或解码实体，不能直接用来计算列号。
function vueSource(text, doc, read) {
  const root = parse(text, { parseMode: "sfc", onError: () => {} });
  const classes = [];
  const styles = [];
  const imports = [];
  const aliases = new Map();
  const constants = new Map();
  const templates = [];
  const setup = [];
  function visit(node, scope) {
    if (node.type !== NodeTypes.ELEMENT) return;
    // v-for 和插槽局部变量可能遮蔽同名 setup 常量，保守地只求值字面量。
    if (
      node.props.some(
        (prop) => prop.type === NodeTypes.DIRECTIVE && ["for", "slot"].includes(prop.name),
      )
    )
      scope = new Map();
    for (const prop of node.props) {
      if (
        prop.type === NodeTypes.DIRECTIVE &&
        prop.name === "bind" &&
        prop.arg?.isStatic &&
        prop.arg.content === "class" &&
        prop.exp
      ) {
        classes.push(...bindings(prop.exp.loc, scope));
      }
      if (prop.type !== NodeTypes.ATTRIBUTE || prop.name !== "class" || !prop.value) continue;
      const { start, source } = prop.value.loc;
      const quoted = /^["']/.test(source);
      const value = quoted ? source.slice(1, -1) : source;
      const offset = start.offset + Number(quoted);
      classes.push(literalClasses(value, offset));
    }
    for (const child of node.children) visit(child, scope);
  }
  for (const block of root.children) {
    if (block.type !== NodeTypes.ELEMENT) continue;
    const attr = (name) => block.props.find((prop) => prop.name === name);
    const src = attr("src")?.value;
    const module = attr("module") ? attr("module").value?.content || "$style" : undefined;
    if (src) {
      if (block.tag === "style")
        imports.push({
          path: src.content,
          at: src.loc.start.offset + Number(/^["']/.test(src.loc.source)),
          module,
          scoped: Boolean(attr("scoped")),
        });
      continue;
    }
    const lang = attr("lang")?.value?.content?.toLowerCase();
    if (block.tag === "script")
      imports.push(
        ...styleImports(
          block.children[0]?.loc,
          lang,
          aliases,
          attr("setup") ? constants : undefined,
          setup,
        ),
      );
    if (block.tag === "template" && (!lang || lang === "html")) templates.push(block);
    if (block.tag !== "style") continue;
    const content = block.children[0]?.loc;
    if (!content || (lang && !["css", "scss", "less"].includes(lang))) continue;
    styles.push({
      start: content.start.offset,
      end: content.end.offset,
      text: content.source,
      language: lang || "css",
      scoped: Boolean(attr("scoped")),
      module,
    });
  }
  function finish(types) {
    setupBindings(setup, constants, types);
    for (const template of templates) visit(template, constants);
    // 普通对象的成员仍归 Volar；仅将组件声明过的样式命名空间交给 CSS。
    const modules = new Set([...styles, ...imports].map((item) => item.module).filter(Boolean));
    for (const group of classes)
      for (const token of group)
        if (aliases.has(token.module)) token.module = aliases.get(token.module);
    const groups = classes.map((group) =>
      group.filter((token) => !token.module || modules.has(token.module)),
    );
    return { root, classes: groups, styles, imports };
  }
  if (read) return resolveTypes(doc, setup, read).then(finish);
  const types = new Map();
  collectTypes(setup, types);
  return finish(types);
}
vueSource.withImports = async (doc, ctx, read) => vueSource(doc.text, doc, read);
module.exports = vueSource;
