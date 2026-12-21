import { parse } from "@babel/parser";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";
export { customRule } from "./tailwind-rules.mjs";

const scales = {
  colors: "color",
  spacing: "spacing",
  inset: "inset",
  padding: "padding",
  margin: "margin",
  width: "width",
  height: "height",
  size: "size",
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
    let lineHeight;
    if (literal(value)) text = String(value.value);
    // 字号元组的第二项是行高或选项，只有字体族等列表才以逗号拼接。
    else if (value?.type === "ArrayExpression" && prefix.startsWith("--text-")) {
      const [first, second] = value.elements.map((el) => resolve(unwrap(el)));
      if (!literal(first)) return;
      text = String(first.value);
      const lh = literal(second)
        ? second
        : resolve(unwrap(properties(second).get("lineHeight")?.value));
      if (literal(lh)) lineHeight = String(lh.value);
    } else if (value?.type === "ArrayExpression" && value.elements.every(literal)) {
      text = value.elements.map((item) => item.value).join(", ");
    } else return;
    visited.delete(prop);
    tokens.set(prefix, {
      value: text,
      ...(lineHeight === undefined ? {} : { lineHeight }),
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

/**
 * 根因：此前 Monorepo 扫描以配置文件全文 `.includes(pkgDir)` 判断归属，注释中提及无关包名也会改变选择。
 * 修复依据：通过 AST 仅提取 `content`（数组或 `content.files`）中的静态字符串字面量模式，完全忽略注释与无关文本。
 */
export function configContentPatterns(doc) {
  const parsed = parseConfigAst(doc);
  if (!parsed) return [];
  const resolve = (node) => (node?.type === "Identifier" ? parsed.constants.get(node.name) : node);
  const contentNode = resolve(properties(resolve(parsed.config)).get("content")?.value);
  const filesNode =
    contentNode?.type === "ArrayExpression"
      ? contentNode
      : contentNode?.type === "ObjectExpression"
        ? resolve(properties(contentNode).get("files")?.value)
        : undefined;
  if (filesNode?.type !== "ArrayExpression") return [];
  const out = [];
  for (const el of filesNode.elements) {
    const val = resolve(unwrap(el));
    if (val?.type === "StringLiteral" && val.value.trim()) out.push(val.value.trim());
  }
  return out;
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
      for (const token of block[1].matchAll(/(--[\w*-]+)\s*:\s*([^;{}]+)/g)) {
        const key = token[1];
        const value = token[2].trim();
        const at = start + token.index;
        const location = { uri: file.uri, range: rangeAt(at, at + key.length) };
        // 重置以声明顺序为准，清理旧值后继续接收同一命名空间内的新声明。
        if (/^--(?:[\w-]+-)?\*$/.test(key) && /^initial$/i.test(value)) {
          const namespace = key.slice(0, -1);
          for (const existing of tokens.keys()) {
            if (existing.startsWith(namespace)) tokens.delete(existing);
          }
          if (key === "--*" || Object.values(scales).includes(namespace.slice(2, -1))) {
            (tokens.disabled ??= new Set()).add(key);
          }
          continue;
        }
        tokens.set(key, { value, location });
      }
    }
  }
  await load(doc, 0);
  return tokens;
}
