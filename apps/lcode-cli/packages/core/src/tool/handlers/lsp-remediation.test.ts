import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { FileSystemPort, LspPort } from "@lcode/contracts";
import { wrapToolOperationAdmissionWithWriteScope } from "../../subagent/write-scope.js";
import { createReadFileStateKey, normalizeReadFileStateMtimeMs } from "../read-file-state.js";
import type { ReadFileStateMap, ToolExecutionContext } from "../types.js";
import { applyPatchToolEntry } from "./apply-patch.js";
import { previewDigest } from "./lsp-evidence.js";
import { formatLspResult } from "./lsp-format.js";
import { lspToolEntry } from "./lsp.js";
import { readToolExecutionTelemetry, toolExecutionLogFields } from "./tool-perf.js";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const point = { line: 1, character: 1 };
const range = { start: point, end: point };

function createLocalFsPort(): FileSystemPort {
  const revisionFor = async (path: string) => {
    const info = await stat(path);
    const buf = await readFile(path);
    return {
      id: `node:${info.dev}:${info.ino}:${info.ctimeMs}:${info.mtimeMs}:${info.size}`,
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
      hash: `sha256:${createHash("sha256").update(buf).digest("hex")}`,
    };
  };
  return {
    async stat({ path }) {
      try {
        const info = await stat(path);
        return {
          path,
          kind: info.isFile() ? "file" : info.isDirectory() ? "directory" : "other",
          sizeBytes: info.size,
          mtimeMs: info.mtimeMs,
          revision: info.isFile() ? await revisionFor(path) : undefined,
        };
      } catch {
        return { path, kind: "missing", sizeBytes: 0 };
      }
    },
    async readTextFile({ path }) {
      const raw = await readFile(path, "utf8");
      const lineEndings = raw.includes("\r\n") ? "CRLF" : "LF";
      const content = raw.replaceAll("\r\n", "\n");
      const buf = Buffer.from(raw, "utf8");
      return {
        path,
        content,
        encoding: "utf8",
        lineEndings,
        bytesRead: buf.byteLength,
        sizeBytes: buf.byteLength,
        truncated: false,
        revision: await revisionFor(path),
      };
    },
    async readBinaryFile({ path }) {
      const buf = await readFile(path);
      return {
        path,
        content: new Uint8Array(buf),
        bytesRead: buf.byteLength,
        sizeBytes: buf.byteLength,
        revision: await revisionFor(path),
      };
    },
    async writeTextFile({ path, content, lineEndings }) {
      const raw = lineEndings === "CRLF" ? content.replaceAll("\n", "\r\n") : content;
      await writeFile(path, raw, "utf8");
      return {
        path,
        bytesWritten: Buffer.byteLength(raw, "utf8"),
        revision: await revisionFor(path),
      };
    },
    createDirectory: async ({ path }) => {
      await mkdir(path, { recursive: true });
      return { path };
    },
    removeFile: async ({ path }) => {
      await rm(path, { force: true });
      return { path, removed: true };
    },
    readTextFileRange: async () => {
      throw new Error("not implemented");
    },
    listDirectory: async () => {
      throw new Error("not implemented");
    },
    searchFiles: async () => {
      throw new Error("not implemented");
    },
    searchText: async () => {
      throw new Error("not implemented");
    },
  };
}

test("workspaceScan verifies retained leases and remote sourceHash snapshots across all scanned files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-core-scan-lease-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const aPath = join(root, "a.ts");
  const bPath = join(root, "b.ts");
  await writeFile(aPath, "const a = 'err';\n");
  await writeFile(bPath, "const b = 1;\n");

  let aInvalidated = false;
  let releasedCount = 0;
  let corruptOnB = false;

  const port: LspPort = {
    async query(req, options) {
      options?.onMeta?.({ serverId: "ts", reused: true });
      const text = await readFile(req.filePath, "utf8");
      const isA = req.filePath.endsWith("a.ts");
      if (corruptOnB && !isA) {
        corruptOnB = false;
        await writeFile(aPath, "const a = 'reintroduced';\n");
        aInvalidated = true;
      }
      options?.retainDelivery?.({
        verifySource: async () => {
          const latest = await readFile(req.filePath, "utf8");
          if (latest !== text) throw Object.assign(new Error(), { code: "source_changed" });
        },
        isCurrent: () => !(isA && aInvalidated),
        release: () => {
          releasedCount++;
        },
      });
      const hasErr = text.includes("'err'") || text.includes("'reintroduced'");
      return {
        operation: "diagnostics",
        version: 1,
        status: hasErr ? "ok" : "empty",
        diagnostics: hasErr ? [{ range, severity: 1, code: "2322", message: "Type error" }] : [],
        truncated: false,
        omitted: 0,
        sourceHash: sha256(text),
      };
    },
  };

  const context = {
    workspaceRoot: root,
    workingDirectory: root,
    sessionId: "core-lease-check",
    lspPort: port,
    allowLspRead: async () => true,
    abortSignal: new AbortController().signal,
  } as unknown as ToolExecutionContext;

  const runScan = async () =>
    JSON.parse(
      formatLspResult(
        await lspToolEntry.handler(
          { operation: "workspaceDiagnostics", file_path: "a.ts", files: ["a.ts", "b.ts"] },
          context,
        ),
      ),
    );

  const first = await runScan();
  assert.equal(first.workspace.items.length, 1);
  assert.equal(releasedCount, 2);

  await writeFile(aPath, "const a = 1;\n");
  aInvalidated = false;
  corruptOnB = true;
  await assert.rejects(runScan(), /source_changed/);
  assert.equal(releasedCount, 4);

  aInvalidated = false;
  const third = await runScan();
  assert.equal(third.workspace.items.length, 1);
  assert.equal(third.workspace.comparison, undefined);
  assert.notEqual(third.evidence[0].level, "A");
});

test("workspaceScan deduplicates realpath identities and paginates multi-page per-file diagnostics", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-core-scan-page-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const aPath = join(root, "a.ts");
  await writeFile(aPath, "export const x = 1;\n");

  const allItems = Array.from({ length: 70 }, (_, idx) => ({
    range: { start: { line: idx + 1, character: 1 }, end: { line: idx + 1, character: 5 } },
    severity: 1 as const,
    code: "2322",
    message: `Issue #${idx}`,
  }));

  const port: LspPort = {
    async query(req, options) {
      options?.onMeta?.({ serverId: "ts", reused: true });
      options?.retainDelivery?.({
        canonicalFilePath: "a.ts",
        verifySource: async () => {},
        isCurrent: () => true,
        release: () => {},
      });
      const offset = req.offset ?? 0;
      const slice = allItems.slice(offset, offset + 50);
      const omitted = Math.max(0, allItems.length - offset - slice.length);
      return {
        operation: "diagnostics",
        version: 1,
        status: omitted > 0 ? "partial" : slice.length ? "ok" : "empty",
        diagnostics: slice,
        truncated: omitted > 0,
        omitted,
        ...(omitted > 0 ? { reasons: ["location_limit" as const] } : {}),
        sourceHash: sha256("export const x = 1;\n"),
      };
    },
  };

  const context = {
    workspaceRoot: root,
    workingDirectory: root,
    sessionId: "core-page-session",
    lspPort: port,
    allowLspRead: async () => true,
    abortSignal: new AbortController().signal,
  } as unknown as ToolExecutionContext;

  if (process.platform === "win32") {
    const raw = await lspToolEntry.handler(
      { operation: "workspaceDiagnostics", file_path: "a.ts", files: ["a.ts", "A.ts"] },
      context,
    );
    const perf = toolExecutionLogFields(readToolExecutionTelemetry(raw));
    // 单文件 70 条分 2 页拉取，a.ts 与 A.ts 合并为同一实际文件故总计仅查询 2 页而非 4 页
    assert.equal(perf.lspQueryCount, 2);
    const parsed = JSON.parse(formatLspResult(raw));
    assert.deepEqual(parsed.workspace.files, ["a.ts"]);
    assert.equal(parsed.workspace.items.length, 70);
  }

  const page2 = JSON.parse(
    formatLspResult(
      await lspToolEntry.handler(
        {
          operation: "workspaceDiagnostics",
          file_path: "a.ts",
          files: ["a.ts"],
          offset: 50,
        },
        context,
      ),
    ),
  );
  assert.equal(page2.workspace.items.length, 20);
  assert.equal(page2.workspace.items[0].message, "Issue #50");
});

test("semantic ApplyPatch and subagent write-scope resolve workspace-relative patch paths from subdirectory cwd", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-core-subdir-patch-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const srcDir = join(root, "src");
  await mkdir(srcDir, { recursive: true });
  const filePath = join(srcDir, "a.ts");
  const beforeText = "export const oldName = 1;\n";
  const afterText = "export const newName = 1;\n";
  await writeFile(filePath, beforeText, "utf8");

  const patch = [
    "*** Begin Patch",
    "*** Update File: src/a.ts",
    "@@",
    "-export const oldName = 1;",
    "+export const newName = 1;",
    "*** End Patch",
  ].join("\n");
  const rawDigest = sha256(patch);

  const readState: ReadFileStateMap = new Map();
  const info = await stat(filePath);
  readState.set(createReadFileStateKey(filePath, 1, undefined), {
    path: filePath,
    content: beforeText,
    isPartialView: false,
    readAt: new Date(),
    sourceTool: "Read",
    mtimeMs: normalizeReadFileStateMtimeMs(info.mtimeMs),
    sizeBytes: info.size,
    revisionId: `node:${info.dev}:${info.ino}:${info.ctimeMs}:${info.mtimeMs}:${info.size}`,
  });

  const context = {
    workspaceRoot: root,
    workingDirectory: srcDir,
    sessionId: "subdir-patch-session",
    fileSystemPort: createLocalFsPort(),
    readFileState: readState,
    allowLspRead: async () => true,
    abortSignal: new AbortController().signal,
  } as unknown as ToolExecutionContext;

  const signedDigest = previewDigest(
    context,
    filePath,
    "previewRename",
    1,
    14,
    "newName",
    rawDigest,
  );
  context.lspPort = {
    async query(req) {
      assert.equal(req.filePath, filePath);
      return {
        operation: "previewRename",
        status: "ok",
        omitted: 0,
        truncated: false,
        preview: {
          text: "Rename → newName",
          patch,
          digest: rawDigest,
          files: [{ file_path: "src/a.ts", before: sha256(beforeText), after: sha256(afterText) }],
        },
      };
    },
  };

  const semantic = {
    operation: "previewRename" as const,
    file_path: "a.ts",
    line: 1,
    character: 14,
    query: "newName",
    digest: signedDigest,
  };

  const admission = wrapToolOperationAdmissionWithWriteScope(undefined, {
    agentId: "sub-cwd",
    writablePaths: [filePath],
    exactFiles: true,
    workspaceRoot: root,
  });
  const release = await admission.acquire({
    toolName: "ApplyPatch",
    toolInput: { patch, semantic },
    workingDirectory: srcDir,
    workspaceRoot: root,
  });
  release();

  const out = await applyPatchToolEntry.handler({ patch, semantic }, context);
  assert.ok(!("errorCode" in (out as object)), JSON.stringify(out));
  assert.equal(await readFile(filePath, "utf8"), afterText);
});
