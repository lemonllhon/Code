import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import type { FileSystemPort, LspPort, LspQuery } from "@lcode/contracts";
import { LSP_MAX_OFFSET, lspQuerySchema, type LspResult } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { workspaceScan } from "./workspace-scan.js";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function makeDiag(index: number) {
  return {
    range: {
      start: { line: index + 1, character: 1 },
      end: { line: index + 1, character: 5 },
    },
    severity: 1 as const,
    source: "ts",
    code: "2322",
    message: `error-${String(index).padStart(5, "0")}`,
  };
}

function makeContext(root: string, fileSystemPort?: FileSystemPort): ToolExecutionContext {
  return {
    toolCallId: "tc-r3",
    traceId: "tr-r3",
    sessionId: "sess-r3",
    abortSignal: new AbortController().signal,
    workingDirectory: root,
    workspaceRoot: root,
    workspaceIdentity: `ws:${root}`,
    fileSystemPort,
    allowLspRead: async () => true,
  } as unknown as ToolExecutionContext;
}

test("workspaceScan rejects reordered multi-page diagnostics instead of emitting bogus A-grade resolved deltas", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-scan-r3-order-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = join(root, "a.ts");
  const source = "export const broken = 1;\n";
  writeFileSync(filePath, source);
  const all70 = Array.from({ length: 70 }, (_, i) => makeDiag(i));
  let reverseSecondPage = false;

  const port: LspPort = {
    async query(req, opts) {
      const offset = req.offset ?? 0;
      const list = reverseSecondPage && offset > 0 ? [...all70].reverse() : all70;
      const page = list.slice(offset, offset + 50);
      const omitted = Math.max(0, list.length - (offset + page.length));
      opts?.onMeta?.({ serverId: "ts", reused: true });
      opts?.retainDelivery?.({
        canonicalFilePath: "a.ts",
        async verifySource() {},
        isCurrent: () => true,
        release() {},
      });
      return {
        operation: "diagnostics",
        version: 1,
        sourceHash: sha(source),
        diagnostics: page,
        status: omitted > 0 ? "partial" : "ok",
        truncated: omitted > 0,
        omitted,
        ...(omitted > 0 ? { reasons: ["location_limit"] } : {}),
      } satisfies LspResult;
    },
  };

  const ctx = makeContext(root);
  const anchor: LspQuery = {
    operation: "workspaceDiagnostics",
    filePath,
    position: { line: 0, character: 0 },
    workspaceRoot: root,
  };
  const input = {
    operation: "workspaceDiagnostics" as const,
    file_path: "a.ts",
    files: ["a.ts"],
  };

  const scan1 = await workspaceScan(ctx, port, input, anchor);
  assert.equal(scan1.status, "ok");
  assert.equal(scan1.workspace?.items.length, 70);

  reverseSecondPage = true;
  const scan2 = await workspaceScan(ctx, port, input, anchor);
  assert.equal(scan2.status, "partial");
  assert.ok(scan2.reasons?.includes("workspace_incomplete"));
  assert.equal(scan2.workspace?.comparison, undefined);

  reverseSecondPage = false;
  const scan3 = await workspaceScan(ctx, port, input, anchor);
  assert.equal(scan3.status, "ok");
  assert.equal(scan3.workspace?.items.length, 70);
  // Scan 2 未污染基线，Scan 3 不应产生虚假的 added/resolved 20。
  assert.equal(scan3.workspace?.comparison, undefined);
});

test("workspaceScan uses target fileSystemPort.realpath and ignores host directory junction remapping", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "lcode-scan-r3-dev-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const hostRoot = join(base, "host");
  const targetRoot = join(base, "target");
  mkdirSync(join(hostRoot, "shadow"), { recursive: true });
  mkdirSync(join(targetRoot, "view"), { recursive: true });
  mkdirSync(join(targetRoot, "shadow"), { recursive: true });

  const brokenText = 'export const n: number = "bad";\n';
  const cleanText = "export const n: number = 1;\n";
  writeFileSync(join(hostRoot, "shadow", "a.ts"), cleanText);
  writeFileSync(join(targetRoot, "view", "a.ts"), brokenText);
  writeFileSync(join(targetRoot, "shadow", "a.ts"), cleanText);

  // 执行端（host）存在 view -> shadow 的目录联接/符号链接，但目标设备没有。
  symlinkSync(
    join(hostRoot, "shadow"),
    join(hostRoot, "view"),
    process.platform === "win32" ? "junction" : "dir",
  );

  const requestedFiles: string[] = [];
  const targetFs: FileSystemPort = {
    async realpath(req) {
      // 模拟目标设备自己的文件系统解析：将共享逻辑根映射回 targetRoot（无 view->shadow 链接）。
      const rel = relative(hostRoot, resolve(req.path));
      return { path: resolve(hostRoot, rel) };
    },
    async readBinaryFile(req) {
      const rel = relative(hostRoot, resolve(req.path));
      const text = rel.replaceAll("\\", "/") === "view/a.ts" ? brokenText : cleanText;
      return {
        path: req.path,
        content: new TextEncoder().encode(text),
        sizeBytes: text.length,
        truncated: false,
      };
    },
  } as unknown as FileSystemPort;

  const port: LspPort = {
    async query(req, opts) {
      const rel = relative(hostRoot, req.filePath).replaceAll("\\", "/");
      requestedFiles.push(rel);
      opts?.onMeta?.({ serverId: "ts", reused: true });
      const isView = rel === "view/a.ts";
      return {
        operation: "diagnostics",
        version: 1,
        sourceHash: sha(isView ? brokenText : cleanText),
        diagnostics: isView ? [makeDiag(0)] : [],
        status: isView ? "ok" : "empty",
        truncated: false,
        omitted: 0,
      };
    },
  };

  const ctx = makeContext(hostRoot, targetFs);
  const res = await workspaceScan(
    ctx,
    port,
    { operation: "workspaceDiagnostics", file_path: "view/a.ts", files: ["view/a.ts"] },
    {
      operation: "workspaceDiagnostics",
      filePath: join(hostRoot, "view", "a.ts"),
      position: { line: 0, character: 0 },
      workspaceRoot: hostRoot,
    },
  );
  assert.deepEqual(requestedFiles, ["view/a.ts"]);
  assert.equal(res.status, "ok");
  assert.equal(res.workspace?.items.length, 1);
});

test("workspaceScan caps internal diagnostic pagination at LSP_MAX_OFFSET without throwing protocol_error", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-scan-r3-max-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = join(root, "big.ts");
  const source = "export const big = true;\n";
  writeFileSync(filePath, source);

  const runForTotal = async (total: number) => {
    let maxOffsetSeen = 0;
    const port: LspPort = {
      async query(req, opts) {
        // 每次分页请求都经真实协议 schema 严格校验。
        lspQuerySchema.parse({
          operation: req.operation,
          filePath: req.filePath,
          position: req.position,
          ...(req.includeSourceHash ? { includeSourceHash: true } : {}),
          ...(req.offset !== undefined ? { offset: req.offset } : {}),
        });
        const offset = req.offset ?? 0;
        if (offset > maxOffsetSeen) maxOffsetSeen = offset;
        const remaining = Math.max(0, total - offset);
        const take = Math.min(50, remaining);
        const omitted = Math.max(0, remaining - take);
        opts?.onMeta?.({ serverId: "ts", reused: true });
        opts?.retainDelivery?.({
          canonicalFilePath: "big.ts",
          async verifySource() {},
          isCurrent: () => true,
          release() {},
        });
        return {
          operation: "diagnostics",
          version: 1,
          sourceHash: sha(source),
          diagnostics: Array.from({ length: take }, (_, i) => makeDiag(offset + i)),
          status: omitted > 0 ? "partial" : "ok",
          truncated: omitted > 0,
          omitted,
          ...(omitted > 0 ? { reasons: ["location_limit"] } : {}),
        };
      },
    };
    const res = await workspaceScan(
      makeContext(root),
      port,
      { operation: "workspaceDiagnostics", file_path: "big.ts", files: ["big.ts"] },
      {
        operation: "workspaceDiagnostics",
        filePath,
        position: { line: 0, character: 0 },
        workspaceRoot: root,
      },
    );
    return { res, maxOffsetSeen };
  };

  const exact = await runForTotal(LSP_MAX_OFFSET + 50);
  assert.equal(exact.maxOffsetSeen, LSP_MAX_OFFSET);
  assert.equal(exact.res.status, "partial"); // 输出页上限 100 截断
  assert.ok(!exact.res.reasons?.includes("workspace_incomplete"));

  const over = await runForTotal(LSP_MAX_OFFSET + 51);
  assert.equal(over.maxOffsetSeen, LSP_MAX_OFFSET);
  assert.equal(over.res.status, "partial");
  assert.ok(over.res.reasons?.includes("workspace_incomplete"));
  assert.ok(over.res.reasons?.includes("location_limit"));
});

test("routed LSP target negotiates scanLease, forwards onMeta, and atomically verifies cross-file leases on target", async (t) => {
  const { createRoutedLspTarget } = await import("../project-routing-lsp.js");
  const root = mkdtempSync(join(tmpdir(), "lcode-scan-r3-route-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const aPath = join(root, "a.ts");
  const bPath = join(root, "b.json");
  const aClean = "export const ok: number = 1;\n";
  const bClean = '{ "ok": true }\n';
  writeFileSync(aPath, aClean);
  writeFileSync(bPath, bClean);

  const retained = new Map<string, string>();
  const verifyCalls: string[][] = [];
  const releasedIds: string[] = [];
  let mutateADuringVerify = false;

  const target = createRoutedLspTarget({
    workspacePath: root,
    filesystem: {
      async realpath(req) {
        return { path: resolve(req.path) };
      },
      async readBinaryFile(req) {
        const text = req.path.endsWith("a.ts") ? aClean : bClean;
        return {
          path: req.path,
          content: new TextEncoder().encode(text),
          sizeBytes: text.length,
          truncated: false,
        };
      },
    } as unknown as FileSystemPort,
    invoke: async (_port, method, args) => {
      if (method === "capabilities") {
        const req = (args[0] ?? {}) as Record<string, unknown>;
        return {
          version: 1,
          extensions: [".ts", ".json"],
          supportsBatch: true,
          ...(req.negotiate ? { supportsExplicitCharacter: true } : {}),
          ...(req.acceptScanLease ? { supportsScanLease: true } : {}),
        };
      }
      if (method === "query") {
        const q = args[0] as { filePath: string; scanLeaseId?: string };
        const isA = q.filePath.endsWith("a.ts");
        if (q.scanLeaseId) retained.set(q.scanLeaseId, isA ? "a.ts" : "b.json");
        const result: LspResult = {
          operation: "diagnostics",
          version: 1,
          sourceHash: sha(isA ? aClean : bClean),
          diagnostics: [],
          status: "empty",
          truncated: false,
          omitted: 0,
        };
        if (q.scanLeaseId) {
          return {
            $lspDelivery: true,
            result,
            meta: { serverId: isA ? "typescript" : "json", reused: false },
            canonicalFilePath: isA ? "a.ts" : "b.json",
            hasLease: true,
          };
        }
        return result;
      }
      if (method === "verifyScanLease") {
        const { scanLeaseIds } = args[0] as { scanLeaseIds: string[] };
        verifyCalls.push([...scanLeaseIds]);
        if (mutateADuringVerify) {
          throw Object.assign(new Error("The source changed. Read it again."), {
            code: "source_changed",
          });
        }
        return { ok: true };
      }
      if (method === "releaseScanLease") {
        const { scanLeaseIds } = args[0] as { scanLeaseIds: string[] };
        releasedIds.push(...scanLeaseIds);
        for (const id of scanLeaseIds) retained.delete(id);
        return { ok: true };
      }
      throw new Error(`Unexpected method ${method}`);
    },
  });

  const ctx = makeContext(root);
  const input = {
    operation: "workspaceDiagnostics" as const,
    file_path: "a.ts",
    files: ["a.ts", "b.json"],
  };
  const anchor: LspQuery = {
    operation: "workspaceDiagnostics",
    filePath: aPath,
    position: { line: 0, character: 0 },
    workspaceRoot: root,
  };

  const clean = await workspaceScan(ctx, target.lsp, input, anchor);
  assert.equal(clean.status, "empty");
  // 同源双文件租约被合并为一次目标端原子 verifyScanLease([idA, idB])。
  assert.equal(verifyCalls.length, 1);
  assert.equal(verifyCalls[0]?.length, 2);

  mutateADuringVerify = true;
  await assert.rejects(workspaceScan(ctx, target.lsp, input, anchor), { code: "source_changed" });
  assert.ok(releasedIds.length >= 2);
});
