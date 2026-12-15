import { clean, cssTheme, configTheme, customRule } from "./tailwind-theme.mjs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { __unstable__loadDesignSystem as loadDesignSystem } from "tailwindcss";
import defaults from "tailwindcss/theme.css";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";
import vueSource from "../vue-lsp/vue-source.cjs";

// 仅保留 SFC 中的样式内容，其他字符按 UTF-16 等长遮盖以保留行列。
async function scope(doc, ctx) {
  if (!/\.vue$/i.test(doc.uri)) return doc;
  const { classes, styles } = await vueSource.withImports(doc, ctx, (owner, path) =>
    readRelative(owner, ctx, path),
  );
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
  "tailwind.css",
  "src/styles/tailwind.css",
  "src/styles/globals.css",
  "src/assets/css/main.css",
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
async function project(doc, ctx) {
  // v3 的 @tailwind 指令只标识入口，实际主题仍来自同包配置。
  const local = clean(doc.text);
  if (/\.(css|vue)$/i.test(doc.uri) && /@(?:import\s+["']tailwindcss|config\b|theme\b)/.test(local))
    return cssTheme(doc, ctx);
  let legacy = marker.test(local);
  const dir = dirname(fileURLToPath(doc.uri));
  let folder = dir;
  for (let depth = 0; depth < 10; depth++) {
    const read = (name) => readRelative(doc, ctx, relative(dir, join(folder, name)));
    for (const path of styles) {
      const source = await read(path);
      if (!source) continue;
      const text = clean(source.text);
      if (/@(?:import\s+["']tailwindcss|config\b)/.test(text)) return cssTheme(source, ctx);
      legacy ||= marker.test(text);
    }
    for (const ext of ["js", "ts", "mjs", "cjs", "mts", "cts"]) {
      const config = await read("tailwind.config." + ext);
      if (config) return configTheme(config);
    }
    if (!relative(folder, ctx.workspaceRoot) || (await read("package.json"))) break;
    folder = dirname(folder);
  }
  return legacy ? new Map() : null;
}

function* groups(doc) {
  const text = clean(doc.text);
  const patterns = [];
  if (doc.classes) {
    for (const group of doc.classes) yield group.filter((token) => !token.module);
  } else if (!/\.css$/i.test(doc.uri)) patterns.push(/\sclass(?:Name)?\s*=\s*(["'])([\s\S]*?)\1/g);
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
  const doc = await scope(input, ctx);
  const { offsetAt, rangeAt } = createLineIndex(doc.text);
  const offset = offsetAt(pos);
  for (const tokens of groups(doc)) {
    const matches = tokens.filter(
      (t) => t.at <= offset && offset < t.at + (t.length ?? t.name.length) && t.name.length <= 160,
    );
    if (!matches.length) continue;
    const locations = await project(doc, ctx);
    if (!locations) return;
    const lines = [];
    const definitions = [];
    for (const item of matches) {
      const custom = customRule(item.name, locations);
      const css = custom?.css ?? (await standard).candidatesToCss([item.name])[0];
      if (css) lines.push(item.conditional ? "Candidate: " + item.name + "\n" + css : css);
      if (custom?.location) definitions.push(custom.location);
    }
    const token = matches[0];
    return {
      css: lines.join("\n\n"),
      definitions,
      range: rangeAt(token.at, token.at + (token.length ?? token.name.length)),
    };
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
    return (await resolve(doc, pos, ctx))?.definitions;
  },
  async diagnostics(input, ctx) {
    const doc = await scope(input, ctx);
    const { rangeAt } = createLineIndex(doc.text);
    const theme = await project(doc, ctx);
    if (!theme)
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
      for (const { name, at, conditional } of tokens) {
        if (conditional) continue;
        if (--remaining < 0) return issues;
        if (!/^[\w:-]{1,160}$/.test(name)) continue;
        const variant = name.slice(0, name.lastIndexOf(":") + 1);
        const base = name.slice(variant.length);
        const css = customRule(base, theme)?.css ?? system.candidatesToCss([base])[0];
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
