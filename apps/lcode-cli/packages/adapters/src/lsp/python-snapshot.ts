import { isRecord } from "./documents.js";
import { createHash } from "node:crypto";
import { opendir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

// 只复用可完整检查的本地源码树。虚拟环境、外部导入和自定义搜索路径仍由冷进程分析。
export async function pythonSnapshot(root: string, signal: AbortSignal) {
  const sources: string[] = [];
  const local = new Set<string>();
  const imports = new Set<string>();
  let remaining = 8 * 1024 * 1024;
  let entries = 0,
    files = 0;
  async function visit(dir: string): Promise<boolean> {
    const children = await opendir(dir);
    for await (const child of children) {
      if (++entries > 1500) return false;
      signal.throwIfAborted();
      const name = child.name;
      if (
        child.isSymbolicLink() ||
        /^(?:pyproject\.toml|pyrightconfig\.json|basedpyrightconfig\.json|pyvenv\.cfg|\.?venv|site-packages|\.env)$/iu.test(
          name,
        )
      )
        return false;
      const path = join(dir, name);
      if (child.isDirectory()) {
        if ([".git", "__pycache__"].includes(name)) continue;
        if (!(await visit(path))) return false;
        continue;
      }
      if (!/\.pyi?$/iu.test(name)) continue;
      if (++files > 128 || !child.isFile() || (await stat(path)).size > remaining) return false;
      const bytes = await readFile(path, { signal });
      remaining -= bytes.length;
      if (remaining < 0) return false;
      const rel = relative(root, path);
      local.add(rel.split(sep)[0]!.replace(/\.pyi?$/u, ""));
      sources.push(JSON.stringify([rel, createHash("sha256").update(bytes).digest("hex")]));
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      for (const match of text.matchAll(
        /(?:^|[;:])\s*(?:from\s+([^\s]+)|import\s+([^\r\n;#]+))/gmu,
      )) {
        if (match[1]?.startsWith(".")) continue;
        for (const entry of (match[1] ?? match[2]!).split(","))
          imports.add(entry.trim().split(/[.\s]/u)[0]!);
      }
    }
    return true;
  }
  try {
    if (!(await visit(root))) return;
    for (const name of imports)
      if (
        !local.has(name) &&
        !["abc", "typing", "__future__", "collections", "dataclasses", "sys", "os"].includes(name)
      )
        return;
    return createHash("sha256").update(JSON.stringify(sources.sort())).digest("hex");
  } catch {
    signal.throwIfAborted();
    return;
  }
}

export class PythonDocuments {
  private readonly retained = new Set<string>();
  private snapshot?: string;
  private retainedBytes = 0;
  prepare(snapshot: string | undefined, uri: string, bytes: number) {
    if (
      this.snapshot &&
      (snapshot !== this.snapshot ||
        (!this.retained.has(uri) &&
          (this.retained.size >= 8 || this.retainedBytes + bytes > 8 * 1024 * 1024)))
    )
      return false;
    this.snapshot = snapshot;
    if (!this.retained.has(uri)) this.retainedBytes += bytes;
    return true;
  }

  notification(method: string, params?: unknown) {
    if (this.snapshot && isRecord(params) && isRecord(params.textDocument)) {
      const doc = params.textDocument;
      if (method === "textDocument/didClose") return;
      if (method === "textDocument/didOpen" && typeof doc.uri === "string") {
        if (this.retained.has(doc.uri)) {
          return {
            method: "textDocument/didChange",
            params: {
              textDocument: { uri: doc.uri, version: doc.version },
              contentChanges: [{ text: doc.text }],
            },
          };
        }
        this.retained.add(doc.uri);
      }
    }
    return { method, params };
  }
}
