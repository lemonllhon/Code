const ts = require("typescript");
const { NodeTypes, ElementTypes } = require("@vue/compiler-dom");

// 顶层变量名无法表达组件的对外契约。只从当前 SFC 的静态声明提取候选，不执行项目代码。
const roles = new Map([
  ["defineProps", "prop"],
  ["defineEmits", "emit"],
  ["defineModel", "model"],
  ["defineSlots", "slot"],
  ["defineExpose", "expose"],
]);

function scriptContracts(source, offset, record) {
  const types = new Map();
  for (const statement of source.statements) {
    if (ts.isInterfaceDeclaration(statement)) types.set(statement.name.text, statement.members);
    if (ts.isTypeAliasDeclaration(statement) && ts.isTypeLiteralNode(statement.type))
      types.set(statement.name.text, statement.type.members);
  }

  function add(role, node, label) {
    if (!node || !(ts.isIdentifier(node) || ts.isStringLiteralLike(node))) return;
    const quote = ts.isStringLiteralLike(node) ? 1 : 0;
    const start = offset + node.getStart(source) + quote;
    const end = offset + node.end - quote;
    if (start < end)
      record(role + "." + (label ?? node.text), role === "emit" ? 24 : 7, start, end);
  }

  function inspect(call) {
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return;
    if (call.expression.text === "withDefaults") {
      call = call.arguments[0];
      if (
        !call ||
        !ts.isCallExpression(call) ||
        !ts.isIdentifier(call.expression) ||
        call.expression.text !== "defineProps"
      )
        return;
    }
    const role = roles.get(call.expression.text);
    if (!role) return;
    const arg = call.arguments[0];
    if (role === "model") {
      if (!arg || ts.isObjectLiteralExpression(arg)) add(role, call.expression, "modelValue");
      else if (ts.isStringLiteralLike(arg)) add(role, arg);
      return;
    }
    if (arg && ts.isArrayLiteralExpression(arg)) {
      for (const entry of arg.elements) if (ts.isStringLiteralLike(entry)) add(role, entry);
    } else if (arg && ts.isObjectLiteralExpression(arg)) {
      for (const property of arg.properties) add(role, property.name);
    }
    const type = call.typeArguments?.[0];
    if (!type) return;
    const members = ts.isTypeLiteralNode(type)
      ? type.members
      : ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)
        ? types.get(type.typeName.text)
        : undefined;
    for (const member of members ?? []) {
      if (role === "emit" && ts.isCallSignatureDeclaration(member)) {
        const event = member.parameters[0]?.type;
        if (!event) continue;
        for (const candidate of ts.isUnionTypeNode(event) ? event.types : [event]) {
          if (ts.isLiteralTypeNode(candidate) && ts.isStringLiteralLike(candidate.literal))
            add(role, candidate.literal);
        }
      } else add(role, member.name);
    }
  }
  for (const statement of source.statements) {
    if (ts.isExpressionStatement(statement)) inspect(statement.expression);
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        inspect(declaration.initializer);
  }
}

// 使用模板编译器的元素分类，排除原生输入事件和动态名称，不把同名绑定认作已解析引用。
function templateBindings(template, record) {
  function visit(node, parentComponent) {
    if (node.type !== NodeTypes.ELEMENT) return;
    const component = node.tagType === ElementTypes.COMPONENT ? node.tag : undefined;
    for (const directive of node.props) {
      if (directive.type !== NodeTypes.DIRECTIVE) continue;
      const { name, arg } = directive;
      const owner =
        component ?? (node.tag === "template" && name === "slot" ? parentComponent : undefined);
      if (!owner || !["model", "on", "slot", "bind"].includes(name)) continue;
      if (arg && !arg.isStatic) continue;
      if (!arg && name !== "model" && name !== "slot") continue;
      const label = arg?.content ?? (name === "model" ? "modelValue" : "default");
      const start = (arg ?? directive).loc.start.offset;
      const end = arg ? arg.loc.end.offset : start + ("v-" + name).length;
      record(owner + "." + name + "." + label, name === "on" ? 24 : 7, start, end);
    }
    for (const child of node.children) visit(child, component);
  }
  for (const child of template.children) visit(child);
}

module.exports = { scriptContracts, templateBindings };
