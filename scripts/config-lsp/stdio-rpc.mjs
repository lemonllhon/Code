import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".lcode",
  ".idea",
  ".next",
  ".turbo",
  "target",
  "build",
  "dist",
  "out",
  ".gradle",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
]);

export function safeSymbolName(raw, fallback = "item") {
  const cleaned = String(raw ?? "")
    .replace(/[/\\]+/gu, ":")
    .replace(/[\p{Cc}]+/gu, " ")
    .trim();
  return (cleaned || fallback).slice(0, 200);
}

export function createLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (ch === 10) {
      starts.push(i + 1);
    }
  }
  const clamp = (offset) => Math.max(0, Math.min(text.length, offset));
  function positionAt(rawOffset) {
    const offset = clamp(rawOffset);
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: offset - starts[lo] };
  }
  function offsetAt(pos) {
    if (!pos || typeof pos.line !== "number" || typeof pos.character !== "number") return 0;
    if (pos.line < 0) return 0;
    if (pos.line >= starts.length) return text.length;
    const lineStart = starts[pos.line];
    const lineEnd = pos.line + 1 < starts.length ? starts[pos.line + 1] : text.length;
    return Math.max(lineStart, Math.min(lineEnd, lineStart + Math.max(0, pos.character)));
  }
  function rangeAt(startOffset, endOffset = startOffset) {
    const s = clamp(startOffset);
    const e = Math.max(s, clamp(endOffset));
    return { start: positionAt(s), end: positionAt(e) };
  }
  return { text, starts, positionAt, offsetAt, rangeAt };
}

export function uriToPath(uri) {
  try {
    const parsed = new URL(uri);
    return parsed.protocol === "file:" ? fileURLToPath(parsed) : undefined;
  } catch {
    return undefined;
  }
}

export function pathToUri(filePath) {
  return pathToFileURL(resolve(filePath)).href;
}

export function walkWorkspaceFiles(
  rootDir,
  extensions,
  maxFiles = 256,
  maxTotalBytes = 2 * 1024 * 1024,
) {
  if (!rootDir) return [];
  const results = [];
  const queue = [resolve(rootDir)];
  let totalBytes = 0;
  while (queue.length > 0 && results.length < maxFiles && totalBytes < maxTotalBytes) {
    const dir = queue.shift();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles || totalBytes >= maxTotalBytes) break;
      const full = join(dir, entry.name);
      let info;
      try {
        info = lstatSync(full);
      } catch {
        continue;
      }
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) {
        if (!entry.name.startsWith(".") && !IGNORED_DIRS.has(entry.name.toLowerCase())) {
          queue.push(full);
        }
        continue;
      }
      if (!info.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (!extensions.has(ext) || info.size > 512 * 1024) continue;
      if (totalBytes + info.size > maxTotalBytes) continue;
      try {
        const bytes = readFileSync(full);
        if (bytes.includes(0)) continue;
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        totalBytes += bytes.byteLength;
        results.push({ filePath: full, uri: pathToUri(full), text });
      } catch {
        continue;
      }
    }
  }
  return results;
}

export function startStdioLspServer(handlers) {
  const openDocs = new Map();
  let workspaceRoot;
  let pending = Buffer.alloc(0);

  function send(payload) {
    const body = JSON.stringify({ jsonrpc: "2.0", ...payload });
    const length = Buffer.byteLength(body, "utf8");
    process.stdout.write(`Content-Length: ${length}\r\n\r\n${body}`);
  }

  function getDocument(uri) {
    if (openDocs.has(uri)) return openDocs.get(uri);
    const filePath = uriToPath(uri);
    if (!filePath) return undefined;
    try {
      const text = readFileSync(filePath, "utf8");
      return { uri, text, version: 0 };
    } catch {
      return undefined;
    }
  }

  async function dispatch(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params } = msg;
    if (method === "initialize") {
      const folderUri = params?.workspaceFolders?.[0]?.uri ?? params?.rootUri;
      const rawRoot = folderUri ? uriToPath(folderUri) : undefined;
      workspaceRoot = rawRoot ? await realpath(rawRoot).catch(() => rawRoot) : undefined;
      send({
        id,
        result: {
          capabilities: {
            positionEncoding: "utf-16",
            textDocumentSync: { openClose: true, change: 1 },
            diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false },
            documentSymbolProvider: Boolean(handlers.documentSymbols),
            workspaceSymbolProvider: Boolean(handlers.workspaceSymbols),
            definitionProvider: Boolean(handlers.definition),
            referencesProvider: Boolean(handlers.references),
            ...(handlers.completion ? { completionProvider: {} } : {}),
            hoverProvider: Boolean(handlers.hover),
          },
        },
      });
      return;
    }
    if (method === "shutdown") {
      send({ id, result: null });
      return;
    }
    if (method === "exit") {
      process.exit(0);
    }
    if (method === "textDocument/didOpen" && params?.textDocument?.uri) {
      const { uri, text = "", version = 1 } = params.textDocument;
      openDocs.set(uri, { uri, text, version });
      handlers.onDocumentChanged?.(uri);
      return;
    }
    if (method === "textDocument/didChange" && params?.textDocument?.uri) {
      const uri = params.textDocument.uri;
      const change = Array.isArray(params.contentChanges) ? params.contentChanges.at(-1) : null;
      if (change && typeof change.text === "string") {
        openDocs.set(uri, { uri, text: change.text, version: params.textDocument.version ?? 1 });
        handlers.onDocumentChanged?.(uri);
      }
      return;
    }
    if (method === "textDocument/didClose" && params?.textDocument?.uri) {
      openDocs.delete(params.textDocument.uri);
      handlers.onDocumentClose?.(params.textDocument.uri);
      return;
    }
    if (method === "workspace/didChangeWatchedFiles") {
      handlers.onWatchedFilesChanged?.(params?.changes ?? []);
      return;
    }
    if (id === undefined) return;
    try {
      const ctx = { workspaceRoot, openDocs, getDocument };
      let result = null;
      if (method === "textDocument/diagnostic") {
        const doc = getDocument(params?.textDocument?.uri);
        result = { kind: "full", items: doc ? await handlers.diagnostics(doc, ctx) : [] };
      } else if (method === "textDocument/documentSymbol") {
        const doc = getDocument(params?.textDocument?.uri);
        result = doc ? await handlers.documentSymbols(doc, ctx) : [];
      } else if (method === "workspace/symbol") {
        result = await handlers.workspaceSymbols(String(params?.query ?? ""), ctx);
      } else if (method === "textDocument/completion" && handlers.completion) {
        const doc = getDocument(params?.textDocument?.uri);
        result = doc ? await handlers.completion(doc, params?.position, ctx) : [];
      } else if (method === "textDocument/hover") {
        const doc = getDocument(params?.textDocument?.uri);
        result = doc ? await handlers.hover(doc, params?.position, ctx) : null;
      } else if (method === "textDocument/definition") {
        const doc = getDocument(params?.textDocument?.uri);
        result = doc ? await handlers.definition(doc, params?.position, ctx) : null;
      } else if (method === "textDocument/references") {
        const doc = getDocument(params?.textDocument?.uri);
        result = doc ? await handlers.references(doc, params?.position, ctx) : [];
      } else {
        send({ id, error: { code: -32601, message: `Unsupported method: ${String(method)}` } });
        return;
      }
      send({ id, result: result ?? null });
    } catch (error) {
      send({
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : "Internal error" },
      });
    }
  }

  process.stdin.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const sep = pending.indexOf("\r\n\r\n");
      if (sep < 0) return;
      const header = pending.subarray(0, sep).toString("latin1");
      const match = /content-length:\s*(\d+)/iu.exec(header);
      if (!match) {
        process.exit(1);
      }
      const size = Number(match[1]);
      const end = sep + 4 + size;
      if (pending.length < end) return;
      const body = pending.subarray(sep + 4, end).toString("utf8");
      pending = pending.subarray(end);
      void dispatch(JSON.parse(body));
    }
  });
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("close", () => process.exit(0));
}
