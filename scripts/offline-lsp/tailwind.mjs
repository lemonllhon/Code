import {
  contentPatternsMatchFile,
  mergeLinkedMonorepoThemes,
  packageDependsOn,
} from "./tailwind-rules.mjs";
import {
  clean,
  configContentPatterns,
  configThemeWithPresets,
  cssTheme,
  customRule,
} from "./tailwind-theme.mjs";
import { readdir, realpath } from "node:fs/promises";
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
const CONFIG_EXTS = ["ts", "js", "mts", "mjs", "cts", "cjs"];
const MONOREPO_CONTAINERS = ["packages", "apps", "web", "frontend", "client", "ui"];
const SKIP_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".turbo",
  ".next",
]);
const marker =
  /@import\s+["']tailwindcss(?:\/[^"']+)?["']|@tailwind\s+(?:base|utilities|components)\b/;
const standard = loadDesignSystem(defaults);
let previousReset;
// 同一前缀可对应颜色、字号和布局等多种规则。交给离线编译器处理已知命名空间的重置，避免整组误禁。
function standardTheme(theme) {
  if (!theme.disabled?.size) return standard;
  const css = [...theme.disabled]
    .sort()
    .map((name) => name + ": initial;")
    .join("");
  if (previousReset?.css !== css)
    previousReset = { css, system: loadDesignSystem(defaults + "\n@theme {" + css + "}") };
  return previousReset.system;
}

function coversFile(hit, folder, docPath) {
  return (
    hit.theme &&
    (!hit.contentPatterns.length || contentPatternsMatchFile(folder, hit.contentPatterns, docPath))
  );
}

async function probeFolderTheme(doc, ctx, dir, folder) {
  const read = (name) => readRelative(doc, ctx, relative(dir, join(folder, name)));
  let legacy = false;
  for (const path of styles) {
    const source = await read(path);
    if (!source) continue;
    const text = clean(source.text);
    if (/@(?:import\s+["']tailwindcss|config\b)/.test(text)) {
      return {
        theme: await cssTheme(source, ctx),
        contentPatterns: [],
        sourcePath: relative(ctx.workspaceRoot, join(folder, path)).replaceAll("\\", "/"),
        kind: "css",
        legacy: true,
      };
    }
    legacy ||= marker.test(text);
  }
  for (const ext of CONFIG_EXTS) {
    const config = await read("tailwind.config." + ext);
    if (config) {
      return {
        theme: await configThemeWithPresets(config, ctx),
        contentPatterns: configContentPatterns(config),
        sourcePath: relative(ctx.workspaceRoot, join(folder, "tailwind.config." + ext)).replaceAll(
          "\\",
          "/",
        ),
        kind: "config",
        legacy: true,
      };
    }
  }
  return { theme: null, contentPatterns: [], legacy };
}

async function detectMonorepoInfo(doc, ctx, dir) {
  const readRoot = (name) => readRelative(doc, ctx, relative(dir, join(ctx.workspaceRoot, name)));
  const pnpmWs = await readRoot("pnpm-workspace.yaml");
  const rootPkgDoc = await readRoot("package.json");
  let workspaces = [];
  if (rootPkgDoc) {
    try {
      const parsed = JSON.parse(rootPkgDoc.text);
      if (Array.isArray(parsed?.workspaces)) workspaces = parsed.workspaces;
      else if (Array.isArray(parsed?.workspaces?.packages)) workspaces = parsed.workspaces.packages;
    } catch {
      /* ignore invalid root package.json */
    }
  }
  if (pnpmWs) {
    for (const match of pnpmWs.text.matchAll(/^\s*-\s*["']?([^"'\r\n#]+?)["']?\s*$/gm)) {
      const pattern = match[1].trim();
      if (pattern && !pattern.startsWith("!")) workspaces.push(pattern);
    }
  }
  const hasMarker =
    Boolean(pnpmWs) ||
    workspaces.length > 0 ||
    Boolean(await readRoot("turbo.json")) ||
    Boolean(await readRoot("nx.json")) ||
    Boolean(await readRoot("lerna.json"));
  return { isMonorepo: hasMarker, workspaces };
}

async function listSubDirs(rootDir, maxCount) {
  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= maxCount) break;
    if (entry.isSymbolicLink() || entry.name.startsWith(".") || !entry.isDirectory()) continue;
    if (SKIP_SCAN_DIRS.has(entry.name)) continue;
    out.push(join(rootDir, entry.name));
  }
  return out;
}

async function discoverMonorepoCandidateDirs(workspaceRoot, workspaces) {
  const candidates = [];
  const seen = new Set();
  const add = (dirPath) => {
    const key = relative(workspaceRoot, dirPath).replaceAll("\\", "/");
    if (!key || key.startsWith("..") || seen.has(key)) return;
    seen.add(key);
    candidates.push(dirPath);
  };
  const containers = new Set();
  for (const raw of workspaces) {
    const cleanPattern = raw.replaceAll("\\", "/").replace(/\/+$/, "");
    const base = cleanPattern.split("/")[0];
    if (!base || base.includes("*")) continue;
    if (cleanPattern.includes("*")) containers.add(join(workspaceRoot, base));
    else add(join(workspaceRoot, cleanPattern));
  }
  for (const name of MONOREPO_CONTAINERS) containers.add(join(workspaceRoot, name));
  for (const container of containers) {
    if (candidates.length >= 64) break;
    for (const child of await listSubDirs(container, 64 - candidates.length)) add(child);
  }
  if (candidates.length < 32) {
    for (const child of await listSubDirs(workspaceRoot, 32)) {
      if (candidates.length >= 64) break;
      add(child);
    }
  }
  return candidates;
}

async function monorepoFallbackTheme(doc, ctx, dir, docPath, currentPkgDir, currentPkgDoc) {
  const { isMonorepo, workspaces } = await detectMonorepoInfo(doc, ctx, dir);
  if (!isMonorepo) return null;

  // 根因：此前 Monorepo 扫描以全文包含与目录名排序合并兄弟应用配置，导致无关应用被命中、注释影响选择、多应用冲突按目录名相互覆盖。
  // 修复依据：仅依据 AST 解析的 `content` 路径范围与 `package.json` 真实依赖建立归属；无关联不命中，多应用值冲突保留全部来源并明确提示歧义。
  let folder = dirname(currentPkgDir);
  for (let depth = 0; depth < 8; depth++) {
    const hit = await probeFolderTheme(doc, ctx, dir, folder);
    if (coversFile(hit, folder, docPath)) return hit.theme;
    if (!relative(folder, ctx.workspaceRoot)) break;
    folder = dirname(folder);
  }

  let currentPkgName = "";
  if (currentPkgDoc) {
    try {
      const parsed = JSON.parse(currentPkgDoc.text);
      if (typeof parsed?.name === "string") currentPkgName = parsed.name;
    } catch {
      /* ignore malformed package.json */
    }
  }
  const candidateDirs = await discoverMonorepoCandidateDirs(ctx.workspaceRoot, workspaces);
  const linked = [];
  for (const candidateDir of candidateDirs) {
    if (!relative(candidateDir, currentPkgDir)) continue;
    const hit = await probeFolderTheme(doc, ctx, dir, candidateDir);
    if (!coversFile(hit, candidateDir, docPath)) continue;
    if (!hit.contentPatterns.length) {
      if (!currentPkgName) continue;
      const pkg = await readRelative(doc, ctx, relative(dir, join(candidateDir, "package.json")));
      if (!pkg || !packageDependsOn(pkg.text, currentPkgName)) continue;
    }
    linked.push({ theme: hit.theme, sourcePath: hit.sourcePath });
  }
  if (!linked.length) return null;
  return mergeLinkedMonorepoThemes(linked);
}

async function project(doc, ctx) {
  // v3 的 @tailwind 指令只标识入口，实际主题仍来自同包配置。
  const local = clean(doc.text);
  if (/\.(css|vue)$/i.test(doc.uri) && /@(?:import\s+["']tailwindcss|config\b|theme\b)/.test(local))
    return cssTheme(doc, ctx);
  let legacy = marker.test(local);
  const rawDocPath = fileURLToPath(doc.uri);
  const docPath = await realpath(rawDocPath).catch(() => rawDocPath);
  const canonicalRoot = ctx.workspaceRoot
    ? await realpath(ctx.workspaceRoot).catch(() => ctx.workspaceRoot)
    : ctx.workspaceRoot;
  const canonicalCtx =
    canonicalRoot && canonicalRoot !== ctx.workspaceRoot
      ? { ...ctx, workspaceRoot: canonicalRoot }
      : ctx;
  const dir = dirname(docPath);
  let folder = dir;
  let stoppedAtPkgDir;
  let stoppedPkgDoc;
  for (let depth = 0; depth < 10; depth++) {
    const hit = await probeFolderTheme(doc, canonicalCtx, dir, folder);
    if (coversFile(hit, folder, docPath)) return hit.theme;
    legacy ||= hit.legacy;
    if (!relative(folder, canonicalCtx.workspaceRoot)) break;
    const pkgDoc = await readRelative(
      doc,
      canonicalCtx,
      relative(dir, join(folder, "package.json")),
    );
    if (pkgDoc) {
      stoppedAtPkgDir = folder;
      stoppedPkgDoc = pkgDoc;
      break;
    }
    folder = dirname(folder);
  }
  if (stoppedAtPkgDir) {
    const monorepoTheme = await monorepoFallbackTheme(
      doc,
      canonicalCtx,
      dir,
      docPath,
      stoppedAtPkgDir,
      stoppedPkgDoc,
    );
    if (monorepoTheme) return monorepoTheme;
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
      const css = custom?.css ?? (await standardTheme(locations)).candidatesToCss([item.name])[0];
      if (css) lines.push(item.conditional ? "Candidate: " + item.name + "\n" + css : css);
      if (custom) definitions.push(...custom.locations);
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
    const system = await standardTheme(theme);
    let remaining = 2048;
    for (const tokens of groups(doc)) {
      const seen = new Map();
      for (const { name, at, conditional } of tokens) {
        if (conditional) continue;
        if (--remaining < 0) return issues;
        if (!/^[\w:-]{1,160}$/.test(name)) continue;
        const variant = name.slice(0, name.lastIndexOf(":") + 1);
        const base = name.slice(variant.length);
        const custom = customRule(base, theme);
        if (custom?.ambiguous) continue;
        const css = custom?.css ?? system.candidatesToCss([base])[0];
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
