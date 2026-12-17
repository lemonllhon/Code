import { parse } from "@babel/parser";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";

const scales = {
  colors: "color",
  spacing: "spacing",
  inset: "inset",
  padding: "padding",
  margin: "margin",
  width: "width",
  height: "height",
  minWidth: "min-w",
  maxWidth: "max-w",
  minHeight: "min-h",
  maxHeight: "max-h",
  gap: "gap",
  screens: "breakpoint",
  fontSize: "text",
  fontFamily: "font",
  borderRadius: "radius",
  boxShadow: "shadow",
  animation: "animate",
  opacity: "opacity",
  zIndex: "z",
};
const PRESET_EXTS = ["", ".ts", ".js", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.js"];

function unwrap(node) {
  let cur = node;
  for (let i = 0; i < 8 && cur; i++) {
    if (
      [
        "TSAsExpression",
        "TSSatisfiesExpression",
        "TSNonNullExpression",
        "ParenthesizedExpression",
      ].includes(cur.type)
    ) {
      cur = cur.expression;
      continue;
    }
    if (
      cur.type === "CallExpression" &&
      cur.arguments.length === 1 &&
      cur.arguments[0]?.type !== "SpreadElement" &&
      !(cur.callee?.type === "Identifier" && cur.callee.name === "require")
    ) {
      cur = cur.arguments[0];
      continue;
    }
    break;
  }
  return cur;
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

function extractRequireSpec(node) {
  const value = unwrap(node);
  if (
    value?.type === "CallExpression" &&
    value.callee?.type === "Identifier" &&
    value.callee.name === "require" &&
    value.arguments.length === 1 &&
    value.arguments[0]?.type === "StringLiteral"
  ) {
    return value.arguments[0].value;
  }
  return undefined;
}

function parseConfigAst(doc) {
  let body;
  try {
    body = parse(doc.text, { sourceType: "unambiguous", plugins: ["typescript"] }).program.body;
  } catch {
    return null;
  }
  const constants = new Map();
  const localImports = new Map();
  let config;
  for (const statement of body) {
    if (statement.type === "ImportDeclaration" && statement.source?.type === "StringLiteral") {
      const spec = statement.source.value;
      if (spec.startsWith(".")) {
        for (const s of statement.specifiers) {
          if (s.local?.type === "Identifier") localImports.set(s.local.name, spec);
        }
      }
    }
    if (statement.type === "VariableDeclaration" && statement.kind === "const") {
      for (const item of statement.declarations) {
        if (item.id.type !== "Identifier") continue;
        const reqSpec = extractRequireSpec(item.init);
        if (reqSpec?.startsWith(".")) localImports.set(item.id.name, reqSpec);
        else constants.set(item.id.name, unwrap(item.init));
      }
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
  return { constants, localImports, config };
}

function collectConfigTokens(doc, parsed) {
  const tokens = new Map();
  if (!parsed) return tokens;
  const { constants, config } = parsed;
  const { rangeAt } = createLineIndex(doc.text);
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

export function configTheme(doc) {
  return collectConfigTokens(doc, parseConfigAst(doc));
}

export async function configThemeWithPresets(doc, ctx, depth = 0, seen = new Set()) {
  const tokens = new Map();
  if (depth > 4 || seen.has(doc.uri)) return tokens;
  seen.add(doc.uri);
  const parsed = parseConfigAst(doc);
  if (!parsed) return tokens;
  const resolve = (node) => (node?.type === "Identifier" ? parsed.constants.get(node.name) : node);
  const presetsNode = resolve(properties(resolve(parsed.config)).get("presets")?.value);
  if (presetsNode?.type === "ArrayExpression" && ctx) {
    for (const el of presetsNode.elements) {
      const target = unwrap(el);
      const spec =
        target?.type === "Identifier"
          ? parsed.localImports.get(target.name)
          : extractRequireSpec(target);
      if (!spec?.startsWith(".")) continue;
      let presetDoc;
      for (const ext of PRESET_EXTS) {
        presetDoc = await readRelative(doc, ctx, spec + ext);
        if (presetDoc) break;
      }
      if (!presetDoc) continue;
      for (const [k, v] of await configThemeWithPresets(presetDoc, ctx, depth + 1, seen)) {
        tokens.set(k, v);
      }
    }
  }
  for (const [k, v] of collectConfigTokens(doc, parsed)) tokens.set(k, v);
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
        for (const [key, value] of await configThemeWithPresets(child, ctx)) tokens.set(key, value);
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
  ps: "padding-inline-start",
  pe: "padding-inline-end",
  m: "margin",
  mx: "margin-inline",
  my: "margin-block",
  mt: "margin-top",
  mb: "margin-bottom",
  ml: "margin-left",
  mr: "margin-right",
  ms: "margin-inline-start",
  me: "margin-inline-end",
  w: "width",
  h: "height",
  size: "size",
  "min-w": "min-width",
  "max-w": "max-width",
  "min-h": "min-height",
  "max-h": "max-height",
  gap: "gap",
  "gap-x": "column-gap",
  "gap-y": "row-gap",
  top: "top",
  right: "right",
  bottom: "bottom",
  left: "left",
  inset: "inset",
  "inset-x": "inset-inline",
  "inset-y": "inset-block",
  start: "inset-inline-start",
  end: "inset-inline-end",
  rounded: "border-radius",
  shadow: "box-shadow",
  font: "font-family",
  animate: "animation",
  opacity: "opacity",
  z: "z-index",
};

const NEGATIVE_ALLOWED = new Set([
  "m",
  "mx",
  "my",
  "mt",
  "mb",
  "ml",
  "mr",
  "ms",
  "me",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "inset-x",
  "inset-y",
  "start",
  "end",
  "z",
]);

// 根因：静态主题解析此前未映射 `theme.extend.inset` 与 `top`/`right`/`bottom`/`left`/`inset-x` 等定位前缀及负值类。
// 修复依据：为定位、宽高、内外边距与间隙补齐对应 theme scale，并按域优先再回退 `--spacing-*` 的 Tailwind 语义顺序解析。
function scaleCandidatesFor(prefix) {
  if (["bg", "text", "border", "ring", "fill", "stroke", "outline"].includes(prefix))
    return ["color"];
  if (
    ["top", "right", "bottom", "left", "inset", "inset-x", "inset-y", "start", "end"].includes(
      prefix,
    )
  )
    return ["inset", "spacing"];
  if (["p", "px", "py", "pt", "pb", "pl", "pr", "ps", "pe"].includes(prefix))
    return ["padding", "spacing"];
  if (["m", "mx", "my", "mt", "mb", "ml", "mr", "ms", "me"].includes(prefix))
    return ["margin", "spacing"];
  if (prefix === "w") return ["width", "spacing"];
  if (prefix === "h") return ["height", "spacing"];
  if (prefix === "size") return ["width", "height", "spacing"];
  if (["min-w", "max-w", "min-h", "max-h"].includes(prefix)) return [prefix, "spacing"];
  if (["gap", "gap-x", "gap-y"].includes(prefix)) return ["gap", "spacing"];
  return [
    {
      rounded: "radius",
      shadow: "shadow",
      font: "font",
      animate: "animate",
      opacity: "opacity",
      z: "z",
    }[prefix] ?? "spacing",
  ];
}

export function customRule(candidate, tokens) {
  const parts = candidate.split(":");
  const rawName = parts.pop();
  const negative = rawName.startsWith("-");
  const name = negative ? rawName.slice(1) : rawName;
  const firstDash = name.indexOf("-");
  if (firstDash < 0 && !parts.length) return;
  let prefix = "";
  let suffix = "";
  if (firstDash > 0) {
    const secondDash = name.indexOf("-", firstDash + 1);
    if (secondDash > 0 && Object.hasOwn(propertiesByPrefix, name.slice(0, secondDash))) {
      prefix = name.slice(0, secondDash);
      suffix = name.slice(secondDash + 1);
    } else {
      prefix = name.slice(0, firstDash);
      suffix = name.slice(firstDash + 1);
    }
  }
  let match;
  if (
    prefix &&
    Object.hasOwn(propertiesByPrefix, prefix) &&
    (!negative || NEGATIVE_ALLOWED.has(prefix))
  ) {
    for (const scale of scaleCandidatesFor(prefix)) {
      const hit = tokens.get("--" + scale + "-" + suffix);
      if (hit) {
        match = hit;
        break;
      }
    }
  }
  const size = !negative && prefix === "text" && tokens.get("--text-" + suffix);
  const item = match || size;
  const screen = parts.map((part) => tokens.get("--breakpoint-" + part)).find(Boolean);
  if (!item && !screen) return;
  const formattedVal = item ? (negative ? `calc(${item.value} * -1)` : item.value) : "";
  const css = item
    ? match && prefix === "size"
      ? `width: ${formattedVal}; height: ${formattedVal};`
      : (match ? propertiesByPrefix[prefix] : "font-size") + ": " + formattedVal + ";"
    : rawName;
  return {
    css: screen ? "@media (min-width: " + screen.value + ") { " + css + " }" : css,
    location: (item || screen).location,
  };
}
