// 仅求值可穷举的字符串。遇到未知分支或超预算时丢弃整组，防止把部分前缀当作真实类名。
function finiteClasses(expression, constants, base) {
  let remaining = 128;
  function evaluate(node, depth, fromScript = false) {
    if (!node || depth > 12 || --remaining < 0) return;
    const child = (value) => evaluate(value, depth + 1, fromScript);
    const literal = (value, start) => {
      if (value.length > 256) return;
      const spans = fromScript || !value ? [] : [{ start: 0, end: value.length, at: base + start }];
      return [{ value, spans }];
    };
    switch (node.type) {
      case "StringLiteral":
        if (node.extra.raw.includes("\\")) return;
        return literal(node.value, node.start + 1);
      case "TSAsExpression":
      case "TSSatisfiesExpression":
        return child(node.expression);
      case "Identifier":
        return evaluate(constants.get(node.name), depth + 1, true);
      case "MemberExpression": {
        if (node.computed || node.object.type !== "Identifier") return;
        const init = constants.get(node.object.name);
        if (init?.type === "ObjectExpression") {
          if (init.properties.some((p) => p.type !== "ObjectProperty" || p.computed)) return;
          const props = init.properties.filter((p) => p.key.name === node.property.name);
          if (props.length === 1) return evaluate(props[0].value, depth + 1, true);
          return;
        }
        if (init?.type !== "CallExpression" || init.callee.name !== "defineProps") return;
        const props = init.typeParameters?.params[0];
        if (props?.type !== "TSTypeLiteral") return;
        const field = props.members.find(
          (item) =>
            item.type === "TSPropertySignature" &&
            !item.computed &&
            item.key.name === node.property.name,
        );
        const type = field?.typeAnnotation?.typeAnnotation;
        if (!type || field.optional) return;
        const choices = type.type === "TSUnionType" ? type.types : [type];
        if (choices.length > 16) return;
        const values = [];
        for (const choice of choices) {
          if (choice.type !== "TSLiteralType" || choice.literal.type !== "StringLiteral") return;
          const item = evaluate(choice.literal, depth + 1, true);
          if (!item) return;
          values.push(...item);
        }
        return values;
      }
      case "ConditionalExpression": {
        const yes = child(node.consequent);
        const no = child(node.alternate);
        if (yes && no && yes.length + no.length <= 16) return [...yes, ...no];
        return;
      }
      case "BinaryExpression":
        if (node.operator === "+") return combine(child(node.left), child(node.right));
        return;
      case "TemplateLiteral": {
        let result = [{ value: "", spans: [] }];
        for (const [i, part] of node.quasis.entries()) {
          if (part.value.raw.includes("\\")) return;
          result = combine(result, literal(part.value.raw, part.start));
          if (node.expressions[i]) result = combine(result, child(node.expressions[i]));
          if (!result) return;
        }
        return result;
      }
    }
  }
  function combine(left, right) {
    if (!left || !right || left.length * right.length > 16) return;
    const output = [];
    for (const a of left) {
      for (const b of right) {
        if (a.value.length + b.value.length > 256) return;
        const shifted = b.spans.map(({ start, end, at }) => ({
          start: start + a.value.length,
          end: end + a.value.length,
          at,
        }));
        output.push({ value: a.value + b.value, spans: [...a.spans, ...shifted] });
      }
    }
    return output;
  }

  const values = evaluate(expression, 0);
  if (!values) return [];
  const tokens = new Map();
  for (const { value, spans } of values) {
    for (const match of value.matchAll(/\S+/gu)) {
      const name = match[0];
      const end = match.index + name.length;
      const anchor = spans.find((item) => item.end > match.index && item.start < end);
      const start = Math.max(match.index, anchor?.start ?? 0);
      // 无字面量锚点的变量仅参与反查，正向跳转仍由 Volar 定位变量声明。
      const span = anchor
        ? {
            at: anchor.at + start - anchor.start,
            length: Math.min(anchor.end, end) - start,
          }
        : {
            at: base + expression.start,
            length: expression.end - expression.start,
            reverseOnly: true,
          };
      tokens.set(span.at + ":" + name, { name, ...span, conditional: true });
    }
  }
  return [...tokens.values()];
}
module.exports = finiteClasses;
