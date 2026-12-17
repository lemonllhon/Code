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
    if (cache.size >= 8192 || bytes >= 32 * 1024 * 1024) return;
    const target = await readRelative(owner, ctx, path);
    if (target) bytes += Buffer.byteLength(target.text);
    cache.set(key, target);
    return target;
  };
}

export async function externalStyles(doc, ctx, imports, read = styleReader(ctx)) {
  const seen = new Set();
  const results = [];
  let budget = 64;
  async function visit(owner, link, depth) {
    if (depth > 10 || budget <= 0) return;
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

export function definitions(block, names) {
  const { tree, file } = parse({ uri: block.uri, text: block.text, version: 0 });
  return classSelectors(tree, block)
    .filter((token) => names.has(token.name))
    .map(({ name, at }) => ({
      name,
      uri: block.uri,
      range: { start: file.positionAt(at), end: file.positionAt(at + name.length) },
    }));
}

const excluded = new Set(["node_modules", "vendor", "dist", "target", "out", "build", "coverage"]);
async function* componentPaths(root) {
  const dirs = [root];
  let files = 0;
  for (let i = 0; i < dirs.length; i++) {
    const entries = await readdir(dirs[i], { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const path = join(dirs[i], entry.name);
      if (entry.isDirectory() && !excluded.has(entry.name) && dirs.length < 8192) dirs.push(path);
      if (!entry.isFile() || !/\.vue$/i.test(path)) continue;
      yield path;
      if (++files >= 32768) return;
    }
  }
}

// 每个服务进程只持有一个已授权根的紧凑反向索引。原文和完整语法树在批次结束后释放。
// Windows 下文件变更通知与磁盘路径可能存在盘符或文件名大小写差异，依赖表统一按规范化键匹配。
const pathKey = (value) => {
  const resolved = resolve(value);
  if (process.platform === "win32") return resolved.toLowerCase();
  if (process.platform === "darwin") {
    return resolved.normalize("NFC").replace(/^\/(var|tmp|etc)(?=\/|$)/u, "/private/$1");
  }
  return resolved;
};

let current;
function newIndex(root) {
  return {
    root,
    files: new Map(),
    dependents: new Map(),
    names: new Map(),
    dirty: new Set(),
    count: 0,
    pending: null,
  };
}
export function invalidateConsumers(changes) {
  if (!current) return;
  for (const { uri } of changes) {
    const path = fileURLToPath(uri);
    if (/\.ts$/i.test(uri)) {
      for (const owner of current.dependents.get(pathKey(path)) ?? []) current.dirty.add(owner);
    } else if (/\.vue$/i.test(uri)) {
      const parts = relative(current.root, path).split(/[\\/]/);
      if (parts.some((part) => part.startsWith(".") || excluded.has(part))) continue;
      current.dirty.add(pathKey(path));
    }
    if (current.dirty.size > 2048) {
      current = undefined;
      return;
    }
  }
}

function removeComponent(index, path) {
  const old = index.files.get(path);
  if (!old) return;
  index.files.delete(path);
  index.count -= old.count;
  for (const dependency of old.types) {
    const owners = index.dependents.get(dependency);
    owners.delete(path);
    if (!owners.size) index.dependents.delete(dependency);
  }
  for (const name of old.names) {
    const paths = index.names.get(name);
    paths.delete(path);
    if (!paths.size) index.names.delete(name);
  }
}

async function update(index, doc, ctx, paths, vueSource) {
  const base = dirname(fileURLToPath(doc.uri));
  let bytes = 0;
  const read = styleReader(ctx);
  async function batch(items) {
    const docs = await Promise.all(
      items.map((path) => readRelative(doc, ctx, relative(base, path))),
    );
    for (const [i, other] of docs.entries()) {
      const path = pathKey(items[i]);
      removeComponent(index, path);
      if (!other) continue;
      bytes += Buffer.byteLength(other.text);
      if (!/@(?:import|use|forward)|\bsrc\s*=|\bimport\b/.test(other.text)) continue;
      const types = new Set();
      // 缺失文件也建立依赖，首次创建或替换类型时才能重新解析原组件。
      const sfc = await vueSource.withImports(other, ctx, async (owner, link) => {
        types.add(pathKey(resolve(dirname(path), link)));
        const target = await read(owner, link);
        if (target) types.add(pathKey(fileURLToPath(target.uri)));
        return target;
      });
      const imports = dependencies(sfc);
      const tokens = sfc.classes.flat();
      if (!imports.length || (!tokens.length && !types.size)) continue;
      const count = tokens.length + imports.length + types.size;
      if (index.count + count > 150000 || index.files.size >= 32768) continue;
      const names = new Set(tokens.map((token) => token.name));
      const { rangeAt } = createLineIndex(other.text);
      const positions = tokens.map((token) => ({
        ...token,
        range: rangeAt(token.at, token.at + (token.length ?? token.name.length)),
      }));
      index.files.set(path, { uri: other.uri, names, imports, positions, count, types });
      for (const dependency of types) {
        if (!index.dependents.has(dependency)) index.dependents.set(dependency, new Set());
        index.dependents.get(dependency).add(path);
      }
      index.count += count;
      for (const name of names) {
        if (!index.names.has(name)) index.names.set(name, new Set());
        index.names.get(name).add(path);
      }
    }
  }
  let items = [];
  for await (const path of paths) {
    items.push(path);
    if (items.length === 24) {
      await batch(items);
      items = [];
      if (bytes >= 128 * 1024 * 1024) break;
    }
  }
  if (items.length) await batch(items);
}

async function indexFor(doc, ctx, vueSource) {
  const root = ctx.workspaceRoot;
  const fresh = current?.root !== root;
  if (fresh) current = newIndex(root);
  const index = current;
  const paths = fresh ? componentPaths(root) : index.dirty;
  index.dirty = new Set();
  if (fresh || paths.size) {
    // 多个查询共用一次建表，更新期间收到的通知留给下一批。
    index.pending = Promise.resolve(index.pending).then(() =>
      update(index, doc, ctx, paths, vueSource),
    );
  }
  try {
    await index.pending;
  } catch (error) {
    if (current === index) current = undefined;
    throw error;
  }
  return index;
}

export async function consumers(doc, ctx, targets, vueSource, read = styleReader(ctx)) {
  const index = await indexFor(doc, ctx, vueSource);
  const names = new Set([...targets.values()].flatMap((set) => [...set]));
  const paths = new Set();
  for (const name of names) for (const path of index.names.get(name) ?? []) paths.add(path);
  const out = [];
  for (const path of [...paths].sort()) {
    const entry = index.files.get(path);
    if (!entry || entry.uri === doc.uri) continue;
    const tokens = entry.positions.filter((token) => names.has(token.name));
    const modules = new Set(tokens.map((token) => token.module));
    const blocks = await externalStyles(
      entry,
      ctx,
      entry.imports.filter((link) => modules.has(link.module)),
      read,
    );
    const seen = new Set();
    for (const token of tokens) {
      if (
        seen.has(token.at) ||
        !blocks.some(
          (block) => block.module === token.module && targets.get(block.uri)?.has(token.name),
        )
      )
        continue;
      seen.add(token.at);
      out.push({ uri: entry.uri, range: token.range });
      if (out.length >= 4096) return out;
    }
  }
  return out;
}
