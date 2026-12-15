import { readdir } from "node:fs/promises";
import { join, dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NodeType } from "vscode-css-languageservice/lib/esm/parser/cssNodes.js";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";
import { readRelative } from "./relative.mjs";
import { parse } from "./css.mjs";

export function classSelectors(tree, block) {
  const selectors = [];
  tree.accept((node) => {
    if (node.type === NodeType.ClassSelector && /^\.[\p{L}\p{N}_-]+$/u.test(node.getText())) {
      selectors.push({
        name: node.getText().slice(1),
        at: block.start + node.offset + 1,
        block,
        module: block.module,
      });
    }
    return true;
  });
  return selectors;
}

function links(block) {
  const imports = [];
  const text = block.text.replace(/\/\*[\s\S]*?\*\//g, (s) => " ".repeat(s.length));
  for (const match of text.matchAll(
    /@(?:import|use|forward)\s+(?:url\(\s*)?["']([^"'\r\n]+)["']/g,
  )) {
    const path = match[1];
    if (!path.startsWith(".") && !/\.(?:css|scss|less)$/i.test(path)) continue;
    imports.push({
      path,
      at: block.start + match.index + match[0].indexOf(path),
      module: block.module,
      scoped: block.scoped,
    });
  }
  return imports;
}
export function dependencies(sfc) {
  return [...sfc.imports, ...sfc.styles.flatMap(links)];
}

// 读取缓存只活到本次查询结束，跨组件共享相同文件的文本和预算。
export function styleReader(ctx) {
  const cache = new Map();
  let bytes = 0;
  return async (owner, path) => {
    const key = resolve(dirname(fileURLToPath(owner.uri)), path);
    if (cache.has(key)) return cache.get(key);
    if (cache.size >= 96 || bytes >= 4 * 1024 * 1024) return;
    const target = await readRelative(owner, ctx, path);
    if (target) bytes += Buffer.byteLength(target.text);
    cache.set(key, target);
    return target;
  };
}

export async function externalStyles(doc, ctx, imports, read = styleReader(ctx)) {
  const seen = new Set();
  const results = [];
  let budget = 32;
  async function visit(owner, link, depth) {
    if (depth > 6 || budget <= 0) return;
    const paths = [link.path];
    if (!/\.(css|scss|less)$/i.test(link.path)) {
      if (!link.path.startsWith(".") || /\.\w+$/.test(link.path)) return;
      paths.push(
        link.path + ".scss",
        link.path.replace(/[^/]+$/, "_$&") + ".scss",
        link.path + ".css",
        link.path + ".less",
      );
    }
    for (const path of paths) {
      if (--budget < 0) break;
      if (!/\.(css|scss|less)$/i.test(path)) continue;
      const target = await read(owner, path);
      if (!target) continue;
      const identity = JSON.stringify([target.uri, link.module]);
      if (seen.has(identity)) return;
      seen.add(identity);
      const block = {
        ...link,
        text: target.text,
        start: 0,
        language: path.split(".").at(-1),
        uri: target.uri,
      };
      results.push(block);
      for (const child of links(block)) await visit(target, child, depth + 1);
      return;
    }
  }
  for (const link of imports) await visit(doc, link, 0);
  return results;
}

export function definitions(block, name) {
  const { tree, file } = parse({ uri: block.uri, text: block.text, version: 0 });
  return classSelectors(tree, block)
    .filter((token) => token.name === name)
    .map((token) => ({
      uri: block.uri,
      range: { start: file.positionAt(token.at), end: file.positionAt(token.at + name.length) },
    }));
}

const excluded = new Set(["node_modules", "vendor", "dist", "target", "out", "build", "coverage"]);
// 按需构造反向依赖。只有真实依赖同一规范文件的组件才参与候选匹配。
export async function consumers(doc, ctx, targets, name, vueSource, read = styleReader(ctx)) {
  const out = [];
  const dirs = [ctx.workspaceRoot];
  const base = dirname(fileURLToPath(doc.uri));
  let files = 0;
  let bytes = 0;
  let candidates = 0;
  for (let i = 0; i < dirs.length && i < 128; i++) {
    const entries = await readdir(dirs[i], { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const path = join(dirs[i], entry.name);
      if (entry.isDirectory() && !excluded.has(entry.name) && dirs.length < 128) dirs.push(path);
      if (!entry.isFile() || !/\.vue$/i.test(path)) continue;
      if (++files > 160 || bytes > 2 * 1024 * 1024 || candidates >= 32) return out;
      const other = await readRelative(doc, ctx, relative(base, path));
      if (!other || other.uri === doc.uri) continue;
      bytes += Buffer.byteLength(other.text);
      if (!other.text.includes(name)) continue;
      const sfc = vueSource(other.text);
      const tokens = sfc.classes.flat().filter((item) => item.name === name);
      if (!tokens.length) continue;
      candidates++;
      const blocks = await externalStyles(other, ctx, dependencies(sfc), read);
      const { rangeAt } = createLineIndex(other.text);
      for (const token of tokens) {
        if (blocks.some((block) => targets.has(block.uri) && block.module === token.module))
          out.push({ uri: other.uri, range: rangeAt(token.at, token.at + name.length) });
      }
    }
  }
  return out;
}
