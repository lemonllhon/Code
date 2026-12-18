// Static scanner for wildcard `:0` test listeners missing an explicit loopback host
// (adapted from magpie-community/plugins 6d8310524 / #2543, #2544).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SKIP_DIRS = new Set(["node_modules", "dist", "build", "target", ".git", ".turbo"]);
const TEST_FILE_RE = /\.test\.(?:mjs|cjs|js|ts|tsx)$/u;

export function listTestSourceFiles(root, roots = ["packages", "scripts", "apps"]) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (TEST_FILE_RE.test(entry.name)) {
        out.push(join(dir, entry.name));
      }
    }
  };
  for (const top of roots) walk(join(root, top));
  return out.map((file) => relative(root, file).replaceAll("\\", "/")).sort();
}

function extractBalancedBraceBody(src, openBraceIndex) {
  let depth = 0;
  for (let i = openBraceIndex; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      for (i += 1; i < src.length && src[i] !== ch; i += 1) {
        if (src[i] === "\\") i += 1;
      }
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(openBraceIndex + 1, i);
    }
  }
  return src.slice(openBraceIndex + 1);
}

/**
 * Finds `.listen(0)` calls that pass no explicit host (or `.listen({ port: 0 })` without `host`/`path`)
 * and `Bun.serve({ port: 0 })` calls without `hostname`/`unix`.
 */
export function findWildcardLoopbackBindsInSource(src, fileLabel = "<memory>") {
  const hits = [];
  const bareListenRe = /\.listen\(\s*0\s*(?:,\s*(?:\(\s*\)|[A-Za-z_$][\w$]*\s*=>|function\b)|\))/gu;
  for (const match of src.matchAll(bareListenRe)) {
    const lineStart = src.lastIndexOf("\n", match.index) + 1;
    if (/^\s*(?:\/\/|\*|\/\*)/u.test(src.slice(lineStart, match.index))) continue;
    const lineNumber = src.slice(0, match.index).split("\n").length;
    hits.push(`${fileLabel}:${lineNumber}`);
  }
  const objListenRe = /\.(?:listen|serve)\(\s*\{/gu;
  for (const match of src.matchAll(objListenRe)) {
    const lineStart = src.lastIndexOf("\n", match.index) + 1;
    if (/^\s*(?:\/\/|\*|\/\*)/u.test(src.slice(lineStart, match.index))) continue;
    const body = extractBalancedBraceBody(src, match.index + match[0].length - 1);
    if (!/\bport\s*:\s*0\b/u.test(body)) continue;
    if (/\b(?:host|hostname|path|unix)\b/u.test(body)) continue;
    const lineNumber = src.slice(0, match.index).split("\n").length;
    hits.push(`${fileLabel}:${lineNumber}`);
  }
  return hits;
}

export function scanWildcardLoopbackBinds(root, files = listTestSourceFiles(root)) {
  const out = [];
  for (const file of files) {
    const src = readFileSync(join(root, file), "utf8");
    out.push(...findWildcardLoopbackBindsInSource(src, file));
  }
  return out;
}
