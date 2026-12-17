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

test("Audit-08: native workspace report canonicalizes path aliases on case-insensitive FS, preserves distinct case-sensitive files, and fails closed when identity is unverified", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-scan-audit08-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const aPath = join(root, "a.ts");
  const bPath = join(root, "b.ts");
  const aSrc = "export const a = 1;\n";
  const bSrc = "export const b = 2;\n";
  writeFileSync(aPath, aSrc);
  writeFileSync(bPath, bSrc);

  // 场景 1：大小写不敏感目标 FS（realpath("B.ts") -> "b.ts"），native.items 报 "B.ts" 不得丢弃
  let reportSecond = false;
  let reportAliasCase = true;
  const caseInsensitiveFs: FileSystemPort = {
    async realpath(req) {
      const rel = relative(root, resolve(req.path)).replaceAll("\\", "/");
      if (rel.toLowerCase() === "b.ts") return { path: join(root, "b.ts") };
      return { path: resolve(req.path) };
    },
    async readBinaryFile(req) {
      const rel = relative(root, resolve(req.path)).replaceAll("\\", "/").toLowerCase();
      const text = rel === "a.ts" ? aSrc : bSrc;
      return {
        path: req.path,
        content: new TextEncoder().encode(text),
        sizeBytes: text.length,
        truncated: false,
      };
    },
  } as unknown as FileSystemPort;

  const nativePort: LspPort = {
    async query(req, opts) {
      opts?.onMeta?.({ serverId: "ts", reused: true });
      opts?.retainDelivery?.({
        canonicalFilePath: relative(root, req.filePath).replaceAll("\\", "/"),
        async verifySource() {},
        isCurrent: () => true,
        release() {},
      });
      if (req.operation === "workspaceDiagnostics") {
        const bAlias = reportAliasCase ? "B.ts" : "b.ts";
        return {
          operation: "workspaceDiagnostics",
          sourceHash: sha(aSrc),
          status: reportSecond ? "ok" : "empty",
          omitted: 0,
          truncated: false,
          workspace: {
            scope: "workspace",
            files: ["a.ts", bAlias],
            items: reportSecond ? [{ ...makeDiag(0), file_path: bAlias }] : [],
          },
        };
      }
      return {
        operation: "diagnostics",
        version: 1,
        sourceHash: sha(aSrc),
        diagnostics: [],
        status: "empty",
        omitted: 0,
        truncated: false,
      };
    },
  };

  const ctx = makeContext(root, caseInsensitiveFs);
  const anchor: LspQuery = {
    operation: "workspaceDiagnostics",
    filePath: aPath,
    position: { line: 0, character: 0 },
    workspaceRoot: root,
  };
  const input = { operation: "workspaceDiagnostics" as const, file_path: "a.ts" };

  const s1 = await workspaceScan(ctx, nativePort, input, anchor);
  assert.equal(s1.status, "empty");

  reportSecond = true;
  reportAliasCase = true;
  const s2Alias = await workspaceScan(ctx, nativePort, input, anchor);
  assert.equal(s2Alias.status, "ok", JSON.stringify(s2Alias));
  assert.equal(s2Alias.workspace?.items.length, 1);
  assert.equal(s2Alias.workspace?.items[0]?.file_path, "b.ts");
  assert.deepEqual(s2Alias.workspace?.comparison, { added: 1, existing: 0, resolved: 0 });

  // 场景 2：大小写敏感目标 FS 上 b.ts 与 B.ts 相互独立，不得合并
  const caseSensitiveFs: FileSystemPort = {
    async realpath(req) {
      return { path: resolve(req.path) };
    },
    async readBinaryFile(req) {
      return {
        path: req.path,
        content: new TextEncoder().encode(aSrc),
        sizeBytes: aSrc.length,
        truncated: false,
      };
    },
  } as unknown as FileSystemPort;
  const distinctPort: LspPort = {
    async query(req, opts) {
      opts?.onMeta?.({ serverId: "ts", reused: true });
      opts?.retainDelivery?.({
        async verifySource() {},
        isCurrent: () => true,
        release() {},
      });
      if (req.operation === "workspaceDiagnostics") {
        return {
          operation: "workspaceDiagnostics",
          sourceHash: sha(aSrc),
          status: "ok",
          omitted: 0,
          truncated: false,
          workspace: {
            scope: "workspace",
            files: ["a.ts", "b.ts", "B.ts"],
            items: [
              { ...makeDiag(0), file_path: "b.ts" },
              { ...makeDiag(1), file_path: "B.ts" },
            ],
          },
        };
      }
      return {
        operation: "diagnostics",
        version: 1,
        sourceHash: sha(aSrc),
        diagnostics: [],
        status: "empty",
        omitted: 0,
        truncated: false,
      };
    },
  };
  const sDistinct = await workspaceScan(
    makeContext(root, caseSensitiveFs),
    distinctPort,
    input,
    anchor,
  );
  assert.equal(sDistinct.status, "ok");
  assert.deepEqual(
    sDistinct.workspace?.files,
    ["a.ts", "b.ts", "B.ts"].sort((x, y) => x.localeCompare(y) || (x < y ? -1 : 1)),
  );
  assert.equal(sDistinct.workspace?.items.length, 2);

  // 场景 3：无法确认身份（realpath 不可用且 items 使用异名 B.ts 而 files 仅含 b.ts）必须降级 partial，不得出 A 级比较
  const unverifiedFs: FileSystemPort = {
    async readBinaryFile(req) {
      return {
        path: req.path,
        content: new TextEncoder().encode(aSrc),
        sizeBytes: aSrc.length,
        truncated: false,
      };
    },
  } as unknown as FileSystemPort;
  const mismatchPort: LspPort = {
    async query(req, opts) {
      opts?.onMeta?.({ serverId: "ts", reused: true });
      opts?.retainDelivery?.({ async verifySource() {}, isCurrent: () => true, release() {} });
      if (req.operation === "workspaceDiagnostics") {
        return {
          operation: "workspaceDiagnostics",
          sourceHash: sha(aSrc),
          status: "ok",
          omitted: 0,
          truncated: false,
          workspace: {
            scope: "workspace",
            files: ["a.ts", "b.ts"],
            items: [{ ...makeDiag(0), file_path: "B.ts" }],
          },
        };
      }
      return {
        operation: "diagnostics",
        version: 1,
        sourceHash: sha(aSrc),
        diagnostics: [],
        status: "empty",
        omitted: 0,
        truncated: false,
      };
    },
  };
  const sUnverified = await workspaceScan(
    makeContext(root, unverifiedFs),
    mismatchPort,
    input,
    anchor,
  );
  assert.equal(sUnverified.status, "partial");
  assert.ok(sUnverified.reasons?.includes("workspace_incomplete"));
  assert.equal(sUnverified.workspace?.comparison, undefined);
});

test("Audit-09: workspaceScan verifies boundary duplicates via overlap probe and rejects drifted Unicode pages without polluting baseline", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "lcode-scan-audit09-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const filePath = join(root, "u.ts");
  const source = "export const u = 1;\n";
  writeFileSync(filePath, source);

  const base49 = Array.from({ length: 49 }, (_, i) => makeDiag(i));
  const pos = { start: { line: 50, character: 1 }, end: { line: 50, character: 5 } };
  const nfc = { range: pos, severity: 1 as const, source: "ts", code: "2322", message: "\u00e9" };
  const nfd = { range: pos, severity: 1 as const, source: "ts", code: "2322", message: "e\u0301" };

  let mode: "clean" | "drifted" | "genuine_dup" = "clean";
  const port: LspPort = {
    async query(req, opts) {
      const offset = req.offset ?? 0;
      const list =
        mode === "genuine_dup"
          ? [...base49, nfc, nfc]
          : mode === "drifted" && offset > 0
            ? [...base49, nfc, nfd]
            : [...base49, nfd, nfc];
      const page = list.slice(offset, offset + 50);
      const omitted = Math.max(0, list.length - (offset + page.length));
      opts?.onMeta?.({ serverId: "ts", reused: true });
      opts?.retainDelivery?.({
        canonicalFilePath: "u.ts",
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
      };
    },
  };

  const ctx = makeContext(root);
  const anchor: LspQuery = {
    operation: "workspaceDiagnostics",
    filePath,
    position: { line: 0, character: 0 },
    workspaceRoot: root,
  };
  const input = { operation: "workspaceDiagnostics" as const, file_path: "u.ts", files: ["u.ts"] };

  // 1. 正常基线（51 条）
  mode = "clean";
  const clean1 = await workspaceScan(ctx, port, input, anchor);
  assert.equal(clean1.status, "ok");
  assert.equal(clean1.workspace?.items.length, 51);

  // 2. 模拟服务端续页漂移导致 boundary 重复 "\u00e9"：重叠核验检出不一致，降级 partial 且不污染基线
  mode = "drifted";
  const drifted = await workspaceScan(ctx, port, input, anchor);
  assert.equal(drifted.status, "partial", JSON.stringify(drifted));
  assert.ok(drifted.reasons?.includes("workspace_incomplete"));
  assert.equal(drifted.workspace?.comparison, undefined);

  // 3. 恢复正常后，不得继承漂移轮次的异常计数
  mode = "clean";
  const clean2 = await workspaceScan(ctx, port, input, anchor);
  assert.equal(clean2.status, "ok");
  assert.equal(clean2.workspace?.items.length, 51);
  assert.equal(clean2.workspace?.comparison, undefined);

  // 4. 真实跨页重复诊断 [nfc, nfc]：重叠窗口证实确有两条相同诊断，完整保留 51 条
  mode = "genuine_dup";
  const dupScan = await workspaceScan(ctx, port, input, anchor);
  assert.equal(dupScan.status, "ok", JSON.stringify(dupScan));
  assert.equal(dupScan.workspace?.items.length, 51);
});
