const { parseExpression, parse } = require("@babel/parser");
const finiteClasses = require("./finite-classes.cjs");

function literalClasses(source, offset, conditional = false) {
  return Array.from(source.matchAll(/\S+/gu), (match) => ({
    name: match[0],
    at: offset + match.index,
    conditional,
  }));
}
function bindings(loc, constants) {
  const groups = [];
  const text = loc.source;
  const base = loc.start.offset;
  let expression;
  try {
    expression = parseExpression(text, { plugins: ["typescript"] });
  } catch {
    return groups;
  }
  function literal(node, conditional) {
    const raw = text.slice(node.start + 1, node.end - 1);
    if (!raw.includes("\\")) groups.push(literalClasses(raw, base + node.start + 1, conditional));
  }
  function visit(node, conditional = false) {
    if (!node) return;
    switch (node.type) {
      case "ArrayExpression": {
        const fixed = [];
        for (const item of node.elements) {
          if (item?.type === "StringLiteral" && !item.extra.raw.includes("\\"))
            fixed.push(...literalClasses(item.value, base + item.start + 1, conditional));
          else visit(item, conditional);
        }
        if (fixed.length) groups.push(fixed);
        break;
      }
      case "StringLiteral":
        literal(node, conditional);
        break;
      case "TemplateLiteral":
        if (!node.expressions.length) {
          literal(node, conditional);
          break;
        }
        groups.push(finiteClasses(node, constants, base));
        break;
      case "Identifier":
      case "BinaryExpression":
        groups.push(finiteClasses(node, constants, base));
        break;
      case "ConditionalExpression":
        visit(node.consequent, true);
        visit(node.alternate, true);
        break;
      case "LogicalExpression":
        if (node.operator !== "&&") visit(node.left, true);
        visit(node.right, true);
        break;
      case "TSAsExpression":
      case "TSSatisfiesExpression":
        visit(node.expression, conditional);
        break;
      case "ObjectExpression":
        for (const prop of node.properties) {
          if (
            prop.type !== "ObjectProperty" ||
            (prop.value.type === "BooleanLiteral" && !prop.value.value)
          )
            continue;
          if (prop.computed) {
            visit(prop.key, true);
            continue;
          }
          if (prop.key.type === "Identifier")
            groups.push([{ name: prop.key.name, at: base + prop.key.start, conditional: true }]);
          if (prop.key.type === "StringLiteral") literal(prop.key, true);
        }
        break;
      case "MemberExpression":
      case "OptionalMemberExpression": {
        if (node.object.type !== "Identifier") return;
        const key = node.property;
        const name = node.computed ? key.type === "StringLiteral" && key.value : key.name;
        if (name)
          groups.push([
            {
              name,
              at: base + key.start + Number(node.computed),
              module: node.object.name,
              conditional,
            },
          ]);
        break;
      }
    }
  }
  visit(expression);
  return groups;
}

function styleImports(content, lang, aliases, constants) {
  if (!content || !/\b(import|useCssModule|const)\b/.test(content.source)) return [];
  try {
    const plugins = [];
    if (lang === "ts" || lang === "tsx") plugins.push("typescript");
    if (lang === "jsx" || lang === "tsx") plugins.push("jsx");
    const nodes = parse(content.source, { sourceType: "module", plugins, errorRecovery: true })
      .program.body;
    const imports = [];
    for (const node of nodes) {
      if (node.type === "VariableDeclaration") {
        for (const item of node.declarations) {
          const init = item.init;
          if (constants && node.kind === "const" && item.id.type === "Identifier")
            constants.set(item.id.name, init);
          if (
            item.id.type !== "Identifier" ||
            init?.type !== "CallExpression" ||
            init.callee.name !== "useCssModule"
          )
            continue;
          if (!init.arguments.length) aliases.set(item.id.name, "$style");
          else if (init.arguments[0].type === "StringLiteral")
            aliases.set(item.id.name, init.arguments[0].value);
        }
      }
      if (node.type !== "ImportDeclaration" || node.importKind === "type") continue;
      const path = node.source.value;
      if (!/^\.\.?\x2f.*\.(?:css|scss|less)$/i.test(path)) continue;
      const binding = node.specifiers.find(
        (s) => s.type === "ImportDefaultSpecifier" || s.type === "ImportNamespaceSpecifier",
      );
      imports.push({
        path,
        at: content.start.offset + node.source.start + 1,
        module: binding?.local.name,
        scoped: false,
      });
    }
    return imports;
  } catch {
    return [];
  }
}
module.exports = { bindings, literalClasses, styleImports };
