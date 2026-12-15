import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { __unstable__loadDesignSystem as loadDesignSystem } from "tailwindcss";
import defaults from "tailwindcss/theme.css";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";
import vueSource from "../vue-lsp/vue-source.cjs";

// 仅保留 SFC 中的样式内容，其他字符按 UTF-16 等长遮盖以保留行列。
function scope(doc) {
  if (!/\.vue$/i.test(doc.uri)) return doc;
  const { classes, styles } = vueSource(doc.text);
  const mask = (text) => text.replace(/[^\r\n]/g, " ");
  let text = "";
  for (const block of styles) {
    text += mask(doc.text.slice(text.length, block.start)) + block.text;
  }
  text += mask(doc.text.slice(text.length));
  return { ...doc, text, classes };
}

const styles = [
  "style.css",
  "styles.css",
  "index.css",
  "app.css",
  "main.css",
  "globals.css",
  "src/style.css",
  "src/index.css",
  "src/main.css",
  "src/app.css",
  "app/globals.css",
  "src/app/globals.css",
  "src/assets/main.css",
];
const marker =
  /@import\s+["']tailwindcss(?:\/[^"']+)?["']|@tailwind\s+(?:base|utilities|components)\b/;
const standard = loadDesignSystem(defaults);
function clean(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (s) => " ".repeat(s.length));
}
function theme(doc) {
  const locations = new Map();
  const { rangeAt } = createLineIndex(doc.text);
  for (const block of clean(doc.text).matchAll(/@theme\b[^{}]*\{([^{}]*)\}/g)) {
    const start = block.index + block[0].indexOf("{") + 1;
    for (const token of block[1].matchAll(/(--[\w-]+)\s*:/g)) {
      const at = start + token.index;
      locations.set(token[1], { uri: doc.uri, range: rangeAt(at, at + token[1].length) });
    }
  }
  return locations;
}
async function project(doc, ctx) {
  if (/\.(css|vue)$/i.test(doc.uri) && marker.test(clean(doc.text))) return theme(doc);
  const dir = dirname(fileURLToPath(doc.uri));
  let folder = dir;
  for (let depth = 0; depth < 10; depth++) {
    const read = (name) => readRelative(doc, ctx, relative(dir, join(folder, name)));
    for (const path of styles) {
      const source = await read(path);
      if (source && marker.test(clean(source.text))) return theme(source);
    }
    for (const ext of ["js", "ts", "mjs", "cjs", "mts", "cts"]) {
      if (await read("tailwind.config." + ext)) return new Map();
    }
    if (!relative(folder, ctx.workspaceRoot) || (await read("package.json"))) break;
    folder = dirname(folder);
  }
  return null;
}

function* groups(doc) {
  const text = clean(doc.text);
  const patterns = [];
  if (doc.classes) yield* doc.classes;
  else if (!/\.css$/i.test(doc.uri)) patterns.push(/\sclass(?:Name)?\s*=\s*(["'])([\s\S]*?)\1/g);
  if (/\.(css|vue)$/i.test(doc.uri)) patterns.push(/@apply(\s+)([^;{}]*)/g);
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const body = match[2];
      if (/[{}$\x60]/.test(body)) continue;
      const start = match.index + match[0].indexOf(match[1]) + match[1].length;
      yield Array.from(body.matchAll(/\S+/g), (m) => ({ name: m[0], at: start + m.index }));
    }
  }
}

async function resolve(input, pos, ctx) {
  const doc = scope(input);
  const { offsetAt, rangeAt } = createLineIndex(doc.text);
  const offset = offsetAt(pos);
  for (const tokens of groups(doc)) {
    const token = tokens.find((t) => t.at <= offset && offset < t.at + t.name.length);
    if (!token || token.name.length > 160) continue;
    const locations = await project(doc, ctx);
    if (!locations) return;
    const name = token.name.split(":").at(-1);
    const color = /^(bg|text|border)-([\w-]+)$/.exec(name);
    const key = color && "--color-" + color[2];
    const location = locations.get(key);
    let css;
    if (location) {
      const property = { bg: "background-color", text: "color", border: "border-color" }[color[1]];
      css = property + ": var(" + key + ");";
    } else {
      [css] = (await standard).candidatesToCss([token.name]);
    }
    return { css, location, range: rangeAt(token.at, token.at + token.name.length) };
  }
}

export default {
  async hover(doc, pos, ctx) {
    const result = await resolve(doc, pos, ctx);
    if (result?.css)
      return {
        contents: { kind: "markdown", value: "Tailwind CSS (static)\n\n" + result.css },
        range: result.range,
      };
  },
  async definition(doc, pos, ctx) {
    return (await resolve(doc, pos, ctx))?.location;
  },
  async diagnostics(input, ctx) {
    const doc = scope(input);
    const { rangeAt } = createLineIndex(doc.text);
    if (!(await project(doc, ctx)))
      return [
        {
          severity: 3,
          range: rangeAt(0),
          source: "tailwindcss",
          message:
            "No local Tailwind configuration or CSS entry detected. Static checks unavailable.",
        },
      ];
    const issues = [];
    const system = await standard;
    let remaining = 2048;
    for (const tokens of groups(doc)) {
      const seen = new Map();
      for (const { name, at } of tokens) {
        if (--remaining < 0) return issues;
        if (!/^[\w:-]{1,160}$/.test(name)) continue;
        const variant = name.slice(0, name.lastIndexOf(":") + 1);
        const [css] = system.candidatesToCss([name.slice(variant.length)]);
        if (!css) continue;
        const properties = [...css.matchAll(/^\s*([a-z][\w-]*):/gm)].map((m) => m[1]).sort();
        if (!properties.length) continue;
        const key = variant + properties.join(",");
        const previous = seen.get(key);
        if (previous && previous !== name)
          issues.push({
            severity: 2,
            range: rangeAt(at, at + name.length),
            source: "tailwindcss",
            code: "cssConflict",
            message: name + " conflicts with " + previous + " (" + properties.join(", ") + ")",
          });
        seen.set(key, name);
      }
    }
    return issues;
  },
};
