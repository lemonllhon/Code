import { parse } from "@babel/parser";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";

const scales = {
  colors: "color",
  spacing: "spacing",
  screens: "breakpoint",
  fontSize: "text",
  fontFamily: "font",
  borderRadius: "radius",
  boxShadow: "shadow",
  animation: "animate",
  opacity: "opacity",
  zIndex: "z",
};
function unwrap(node) {
  while (["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"].includes(node?.type))
    node = node.expression;
  return node;
}
function properties(node) {
  const result = new Map();
  const value = unwrap(node);
  if (value?.type !== "ObjectExpression") return result;
  for (const prop of value.properties) {
    if (prop.type !== "ObjectProperty" || prop.computed) continue;
    const key = prop.key.name ?? prop.key.value;
    if (key !== undefined) result.set(String(key), prop);
  }
  return result;
}

export function configTheme(doc) {
  const tokens = new Map();
  const { rangeAt } = createLineIndex(doc.text);
  let body;
  try {
    body = parse(doc.text, { sourceType: "unambiguous", plugins: ["typescript"] }).program.body;
  } catch {
    return tokens;
  }
  const constants = new Map();
  let config;
  for (const statement of body) {
    if (statement.type === "VariableDeclaration" && statement.kind === "const") {
      for (const item of statement.declarations)
        if (item.id.type === "Identifier") constants.set(item.id.name, unwrap(item.init));
    }
    if (statement.type === "ExportDefaultDeclaration") config = unwrap(statement.declaration);
    const expression = statement.expression;
    if (
      expression?.type === "AssignmentExpression" &&
      expression.operator === "=" &&
      expression.left.object?.name === "module" &&
      expression.left.property?.name === "exports"
    )
      config = unwrap(expression.right);
  }
  const resolve = (node) => (node?.type === "Identifier" ? constants.get(node.name) : node);
  const visited = new Set();
  const theme = resolve(properties(resolve(config)).get("theme")?.value);
  function visit(prefix, prop, depth) {
    if (depth > 8 || visited.has(prop)) return;
    visited.add(prop);
    const value = resolve(unwrap(prop.value));
    if (value?.type === "ObjectExpression") {
      for (const [name, child] of properties(value))
        visit(name === "DEFAULT" ? prefix : prefix + "-" + name, child, depth + 1);
      visited.delete(prop);
      return;
    }
    const literal = (node) => ["StringLiteral", "NumericLiteral"].includes(node?.type);
    let text;
    if (literal(value)) text = String(value.value);
    else if (value?.type === "ArrayExpression" && value.elements.every(literal))
      text = value.elements.map((item) => item.value).join(", ");
    else return;
    visited.delete(prop);
    tokens.set(prefix, {
      value: text,
      location: { uri: doc.uri, range: rangeAt(prop.key.start, prop.key.end) },
    });
  }
  for (const section of [theme, resolve(properties(theme).get("extend")?.value)]) {
    for (const [key, group] of properties(section)) {
      if (!Object.hasOwn(scales, key)) continue;
      for (const [name, prop] of properties(resolve(group.value)))
        visit("--" + scales[key] + "-" + name, prop, 0);
    }
  }
  return tokens;
}

export function clean(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (s) => " ".repeat(s.length));
}
export async function cssTheme(doc, ctx) {
  const tokens = new Map();
  const seen = new Set();
  let budget = 16;
  async function load(file, depth) {
    if (depth > 5 || seen.has(file.uri)) return;
    seen.add(file.uri);
    const text = clean(file.text);
    for (const match of text.matchAll(/@(import|config)\s+["']([^"']+)["']/g)) {
      const [, kind, path] = match;
      if (!path.startsWith(".") || --budget < 0) continue;
      const child = await readRelative(file, ctx, path);
      if (!child) continue;
      if (kind === "config") {
        for (const [key, value] of configTheme(child)) tokens.set(key, value);
      } else if (/\.css$/i.test(path)) await load(child, depth + 1);
    }
    const { rangeAt } = createLineIndex(file.text);
    for (const block of text.matchAll(/@theme\b[^{}]*\{([^{}]*)\}/g)) {
      const start = block.index + block[0].indexOf("{") + 1;
      for (const token of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
        const at = start + token.index;
        tokens.set(token[1], {
          value: token[2].trim(),
          location: { uri: file.uri, range: rangeAt(at, at + token[1].length) },
        });
      }
    }
  }
  await load(doc, 0);
  return tokens;
}

const propertiesByPrefix = {
  bg: "background-color",
  text: "color",
  border: "border-color",
  ring: "--tw-ring-color",
  fill: "fill",
  stroke: "stroke",
  outline: "outline-color",
  p: "padding",
  px: "padding-inline",
  py: "padding-block",
  pt: "padding-top",
  pb: "padding-bottom",
  pl: "padding-left",
  pr: "padding-right",
  m: "margin",
  mx: "margin-inline",
  my: "margin-block",
  mt: "margin-top",
  mb: "margin-bottom",
  ml: "margin-left",
  mr: "margin-right",
  w: "width",
  h: "height",
  gap: "gap",
  rounded: "border-radius",
  shadow: "box-shadow",
  font: "font-family",
  animate: "animation",
  opacity: "opacity",
  z: "z-index",
};
export function customRule(candidate, tokens) {
  const parts = candidate.split(":");
  const name = parts.pop();
  const dash = name.indexOf("-");
  if (dash < 0 && !parts.length) return;
  const prefix = name.slice(0, dash);
  const suffix = name.slice(dash + 1);
  const scale =
    {
      rounded: "radius",
      shadow: "shadow",
      font: "font",
      animate: "animate",
      opacity: "opacity",
      z: "z",
    }[prefix] ??
    (["bg", "text", "border", "ring", "fill", "stroke", "outline"].includes(prefix)
      ? "color"
      : "spacing");
  const variable = "--" + scale + "-" + suffix;
  const match = Object.hasOwn(propertiesByPrefix, prefix) && tokens.get(variable);
  const size = prefix === "text" && tokens.get("--text-" + suffix);
  const item = match || size;
  const screen = parts.map((part) => tokens.get("--breakpoint-" + part)).find(Boolean);
  if (!item && !screen) return;
  const css = item
    ? (match ? propertiesByPrefix[prefix] : "font-size") + ": " + item.value + ";"
    : name;
  return {
    css: screen ? "@media (min-width: " + screen.value + ") { " + css + " }" : css,
    location: (item || screen).location,
  };
}
