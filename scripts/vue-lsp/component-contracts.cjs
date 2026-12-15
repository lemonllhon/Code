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

const frameworkCalls = new Map([
  [
    "vue",
    [
      "ref",
      "shallowRef",
      "reactive",
      "shallowReactive",
      "computed",
      "watch",
      "watchEffect",
      "toRef",
      "toRefs",
      "defineComponent",
    ],
  ],
  ["pinia", ["storeToRefs", "defineStore"]],
  ["vue-router", ["useRouter", "useRoute", "onBeforeRouteLeave", "onBeforeRouteUpdate"]],
]);

// 从导入声明确认来源，避免将同名的业务函数或其他框架的 API 当成 Vue 调用。
function importedCalls(source) {
  const calls = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const moduleName = statement.moduleSpecifier.text;
    const allowed = frameworkCalls.get(moduleName);
    for (const specifier of bindings.elements) {
      const name = (specifier.propertyName ?? specifier.name).text;
      if (!specifier.isTypeOnly && allowed?.includes(name))
        calls.set(specifier.name.text, {
          name,
          role: moduleName === "vue-router" ? "router" : moduleName,
        });
    }
  }
  return calls;
}

function scriptContracts(source, offset, record, setup) {
  const imports = importedCalls(source);
  const types = new Map();
  for (const statement of source.statements) {
    if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement))
      types.set(statement.name.text, statement);
  }

  // 泛型参数决定类型值，静态契约只取本地声明的键。限制展开量，避免循环继承或交叉别名重复遍历。
  function* localMembers(type, visited = new Set(), depth = 0) {
    if (!type || depth > 16 || visited.size >= 128 || visited.has(type)) return;
    visited.add(type);
    if (ts.isTypeLiteralNode(type) || ts.isInterfaceDeclaration(type)) {
      yield* type.members;
      for (const clause of type.heritageClauses ?? [])
        for (const base of clause.types)
          if (ts.isIdentifier(base.expression))
            yield* localMembers(types.get(base.expression.text), visited, depth + 1);
    } else if (ts.isParenthesizedTypeNode(type) || ts.isTypeAliasDeclaration(type)) {
      yield* localMembers(type.type, visited, depth + 1);
    } else if (ts.isIntersectionTypeNode(type)) {
      for (const part of type.types) yield* localMembers(part, visited, depth + 1);
    } else if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      yield* localMembers(types.get(type.typeName.text), visited, depth + 1);
    }
  }

  function add(role, node, label) {
    if (!node || !(ts.isIdentifier(node) || ts.isStringLiteralLike(node))) return;
    const quote = ts.isStringLiteralLike(node) ? 1 : 0;
    const start = offset + node.getStart(source) + quote;
    const end = offset + node.end - quote;
    if (start < end)
      record(role + "." + (label ?? node.text), role === "emit" ? 24 : 7, start, end);
  }

  function runtimeMembers(role, arg) {
    if (arg && ts.isArrayLiteralExpression(arg)) {
      for (const entry of arg.elements) if (ts.isStringLiteralLike(entry)) add(role, entry);
    } else if (arg && ts.isObjectLiteralExpression(arg)) {
      for (const property of arg.properties) add(role, property.name);
    }
  }

  function options(expression) {
    if (
      ts.isCallExpression(expression) &&
      ts.isIdentifier(expression.expression) &&
      imports.get(expression.expression.text)?.name === "defineComponent"
    )
      expression = expression.arguments[0];
    if (!expression || !ts.isObjectLiteralExpression(expression)) return;
    for (const property of expression.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const key = property.name.text;
      if (key === "props") runtimeMembers("prop", property.initializer);
      if (key === "emits") runtimeMembers("emit", property.initializer);
      if (key === "expose") runtimeMembers("expose", property.initializer);
    }
  }

  function inspect(call) {
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return;
    const imported = imports.get(call.expression.text);
    if (imported) {
      if (imported.name !== "defineComponent")
        record(
          imported.role + "." + imported.name,
          12,
          offset + call.expression.getStart(source),
          offset + call.expression.end,
        );
      return;
    }
    if (!setup) return;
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
    runtimeMembers(role, arg);
    const type = call.typeArguments?.[0];
    if (!type) return;
    for (const member of localMembers(type)) {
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
    if (!setup && ts.isExportAssignment(statement) && !statement.isExportEquals)
      options(statement.expression);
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
    let component = node.tagType === ElementTypes.COMPONENT ? node.tag : undefined;
    // <component :is> 的实际对象由运行时决定，避免把 component 当作已解析的父子绑定。
    if (component === "component" || component === "Component") {
      const selector = node.props.find((prop) =>
        prop.type === NodeTypes.ATTRIBUTE
          ? prop.name === "is"
          : prop.name === "bind" && prop.arg?.isStatic && prop.arg.content === "is",
      );
      if (selector?.type === NodeTypes.ATTRIBUTE && selector.value?.content) {
        component = selector.value.content;
      } else {
        const location = selector?.exp?.loc ?? selector?.loc ?? node.loc;
        record("dynamic.component", 7, location.start.offset, location.end.offset);
        component = undefined;
      }
    }
    for (const directive of node.props) {
      if (
        component &&
        directive.type === NodeTypes.ATTRIBUTE &&
        !["key", "ref", "class", "style", "is", "slot"].includes(directive.name)
      ) {
        const start = directive.loc.start.offset;
        record(component + ".bind." + directive.name, 7, start, start + directive.name.length);
      }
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
