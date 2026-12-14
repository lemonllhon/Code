import { lstat, opendir, realpath } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { LspResult } from "@lcode/shared";
import { LspError, readSource } from "./documents.js";
import type { InstalledLspServer } from "./server.js";

const MAX_ENTRIES = 2048;
const MAX_DIRECTORIES = 64;
const MAX_FILES = 64;
const MAX_BYTES = 2 * 1024 * 1024;
const PROJECT_MARKERS = ["tsconfig.json", "jsconfig.json", "package.json", ".git"];
const EXCLUDED = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "coverage",
  "__pycache__",
]);
type Coverage = Set<"request_limit" | "scope_filtered">;
type ContextDocument = { uri: string; languageId: string; text: string };

function excluded(name: string) {
  return name.startsWith(".") || EXCLUDED.has(name.toLowerCase());
}

async function projectBoundary(directory: string, reasons: Coverage) {
  for (const name of PROJECT_MARKERS) {
    try {
      const info = await lstat(join(directory, name));
      if (name === ".git" || name === "package.json") return "package";
      if (!info.isFile()) reasons.add("scope_filtered");
      return "configured";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      reasons.add("scope_filtered");
      return "unknown";
    }
  }
  return undefined;
}

// 无配置时 tsserver 只从已打开的文件推断项目。先检查整条祖先链，再从目标目录向外扩展。
async function* candidates(
  root: string,
  file: string,
  extensions: InstalledLspServer["extensions"],
  reasons: Coverage,
  signal: AbortSignal,
) {
  const ancestors = new Set<string>();
  const start = dirname(file);
  if (relative(root, start).split(sep).some(excluded)) {
    reasons.add("scope_filtered");
    return;
  }
  let foundPackage = false;
  let inspected = 0;
  for (let dir = start; ; dir = dirname(dir)) {
    signal.throwIfAborted();
    if (++inspected > MAX_DIRECTORIES) {
      reasons.add("request_limit");
      return;
    }
    const boundary = await projectBoundary(dir, reasons);
    if (boundary === "configured" || boundary === "unknown") return;
    if (!foundPackage) ancestors.add(dir);
    if (boundary === "package") foundPackage = true;
    if (!relative(root, dir)) break;
  }

  const queue = [...ancestors];
  const queueLimit = MAX_DIRECTORIES - inspected + ancestors.size;
  let scanned = 0;
  for (const dir of queue) {
    signal.throwIfAborted();
    const files: string[] = [];
    const children: string[] = [];
    try {
      if (relative(dir, await realpath(dir))) {
        reasons.add("scope_filtered");
        continue;
      }
      if (!ancestors.has(dir) && (await projectBoundary(dir, reasons))) continue;
      for await (const entry of await opendir(dir)) {
        signal.throwIfAborted();
        if (++scanned > MAX_ENTRIES) {
          reasons.add("request_limit");
          break;
        }
        const name = entry.name;
        if (excluded(name)) continue;
        const path = join(dir, name);
        if (entry.isDirectory() && !ancestors.has(path)) children.push(path);
        else if (
          entry.isFile() &&
          extensions[extname(name).toLowerCase()] &&
          !/\.min\.[^.]+$/i.test(name) &&
          relative(file, path)
        )
          files.push(path);
      }
    } catch {
      signal.throwIfAborted();
      reasons.add("scope_filtered");
      continue;
    }
    yield* files.sort();
    if (scanned > MAX_ENTRIES) return;
    if (queue.length + children.length > queueLimit) reasons.add("request_limit");
    queue.push(...children.sort().slice(0, queueLimit - queue.length));
  }
}

export async function openInferredProject(
  server: InstalledLspServer,
  { root, uri }: { root: string; uri: string },
  signal: AbortSignal,
  open: (document: ContextDocument) => void,
) {
  const reasons: Coverage = new Set();
  const budget = { remainingBytes: MAX_BYTES };
  const extensions = server.inferredExtensions ?? server.extensions;
  let attempted = 0;
  for await (const filePath of candidates(root, fileURLToPath(uri), extensions, reasons, signal)) {
    signal.throwIfAborted();
    if (++attempted > MAX_FILES) {
      reasons.add("request_limit");
      break;
    }
    let document;
    try {
      document = await readSource(
        { workspaceRoot: root, filePath, position: { line: 0, character: 0 } },
        signal,
        root,
        budget,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof LspError)) throw error;
      reasons.add(error.code === "document_too_large" ? "request_limit" : "scope_filtered");
      continue;
    }
    signal.throwIfAborted();
    open({
      uri: document.uri,
      languageId: extensions[extname(filePath).toLowerCase()]!,
      text: document.text,
    });
  }
  signal.throwIfAborted();
  return reasons;
}

export function withCoverage(result: LspResult, coverage?: Coverage): LspResult {
  if (!coverage?.size) return result;
  return {
    ...result,
    status: "partial",
    truncated: result.truncated || coverage.has("request_limit"),
    reasons: [...new Set([...(result.reasons ?? []), ...coverage])],
  };
}
