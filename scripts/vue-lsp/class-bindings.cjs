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
      case "CallExpression": {
        const helper = constants.helpers?.get(node.callee.name);
        if (helper === "clsx") for (const arg of node.arguments) visit(arg, true);
        if (helper === "variants") {
          const [baseClass, options] = constants.get(node.callee.name).arguments;
          const variants = options?.properties?.find((p) => p.key?.name === "variants")?.value;
          const classes = [baseClass];
          for (const variant of variants?.properties ?? []) {
            for (const option of variant.value?.properties ?? []) {
              if (classes.length >= 64) return;
              classes.push(option.value);
            }
          }
          for (const item of classes)
            if (item?.type === "StringLiteral") {
              groups.push(
                literalClasses(item.value, 0, true).map((token) => ({
                  ...token,
                  at: base + node.start,
                  length: node.end - node.start,
                  reverseOnly: true,
                })),
              );
            }
        }
        break;
      }
      case "MemberExpression":
      case "OptionalMemberExpression": {
        if (node.object.type !== "Identifier") return;
        groups.push(finiteClasses(node, constants, base));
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

function styleImports(content, lang, aliases, constants, setup) {
  if (!content || !/\b(import|useCssModule|const)\b/.test(content.source)) return [];
  try {
    const plugins = [];
    if (lang === "ts" || lang === "tsx") plugins.push("typescript");
    if (lang === "jsx" || lang === "tsx") plugins.push("jsx");
    const nodes = parse(content.source, { sourceType: "module", plugins, errorRecovery: true })
      .program.body;
    if (constants) setup.push(...nodes);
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

// 只接受直接导出的有限属性，未解析的继承、泛型或交叉类型都交给 Volar。
function collectTypes(nodes, types, exported = false) {
  for (const node of nodes) {
    const decl =
      node.type === "ExportNamedDeclaration" ? node.declaration : exported ? undefined : node;
    if (!decl || decl.typeParameters) continue;
    if (decl.type === "TSInterfaceDeclaration" && !decl.extends?.length)
      types.set(decl.id.name, { type: "TSTypeLiteral", members: decl.body.body });
    if (decl.type === "TSTypeAliasDeclaration" && decl.typeAnnotation.type === "TSTypeLiteral")
      types.set(decl.id.name, decl.typeAnnotation);
  }
}

async function resolveTypes(doc, nodes, read) {
  const types = new Map();
  collectTypes(nodes, types);
  if (!read) return types;
  const required = new Set();
  for (const node of nodes) {
    if (node.type !== "VariableDeclaration") continue;
    for (const item of node.declarations) {
      if (item.init?.callee?.name === "defineProps")
        required.add(item.init.typeParameters?.params[0]?.typeName?.name);
    }
  }
  let remaining = 16;
  for (const node of nodes) {
    if (node.type !== "ImportDeclaration" || !/^\.{1,2}\//.test(node.source.value)) continue;
    const names = node.specifiers.filter(
      (s) => s.type === "ImportSpecifier" && required.has(s.local.name),
    );
    if (!names.length) continue;
    const path = node.source.value;
    for (const candidate of path.endsWith(".ts")
      ? [path]
      : [path + ".ts", path + ".d.ts", path + "/index.ts"]) {
      if (--remaining < 0) return types;
      const file = await read(doc, candidate);
      if (!file) continue;
      const external = new Map();
      try {
        collectTypes(
          parse(file.text, { sourceType: "module", plugins: ["typescript"] }).program.body,
          external,
          true,
        );
      } catch {
        break;
      }
      for (const s of names)
        if (external.has(s.imported.name)) types.set(s.local.name, external.get(s.imported.name));
      break;
    }
  }
  return types;
}

function setupBindings(nodes, constants, types) {
  const helpers = new Map();
  for (const node of nodes) {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") continue;
    const path = node.source.value;
    for (const item of node.specifiers) {
      const name = item.imported?.name;
      if (path === "vue" && ["computed", "ref", "reactive", "shallowRef"].includes(name))
        helpers.set(item.local.name, name);
      if (
        ["clsx", "classnames"].includes(path) &&
        (item.type === "ImportDefaultSpecifier" || name === "clsx")
      )
        helpers.set(item.local.name, "clsx");
      if (path === "class-variance-authority" && name === "cva")
        helpers.set(item.local.name, "cva");
    }
  }
  for (const node of nodes) {
    if (node.type !== "VariableDeclaration" || node.kind !== "const") continue;
    for (const { id, init } of node.declarations) {
      if (id.type !== "Identifier" || init?.type !== "CallExpression") continue;
      const name = init.callee.name;
      const helper = helpers.get(name);
      const first = init.arguments[0];
      if (name === "defineProps") {
        const type = init.typeParameters?.params[0];
        if (
          type?.type === "TSTypeReference" &&
          !type.typeParameters &&
          types.has(type.typeName.name)
        )
          constants.set(id.name, {
            ...init,
            typeParameters: { params: [types.get(type.typeName.name)] },
          });
      }
      if (helper === "ref" || helper === "shallowRef") constants.set(id.name, first);
      if (
        helper === "computed" &&
        first?.type === "ArrowFunctionExpression" &&
        !first.params.length &&
        !first.async
      )
        constants.set(id.name, first.body);
      if (helper === "reactive" && first?.type === "ObjectExpression")
        constants.set(id.name, first);
      if (helper === "cva") helpers.set(id.name, "variants");
    }
  }
  constants.helpers = helpers;
}
module.exports = {
  bindings,
  literalClasses,
  styleImports,
  resolveTypes,
  setupBindings,
  collectTypes,
};
