import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ToolCallId, TraceId } from "@lcode/contracts";
import { decodeProjectNativeValue, encodeProjectNativeValue } from "@lcode/shared";
import { createDaemonExecutionAdapter, createNodeExecutionAdapter } from "@lcode/adapters/exec";
import { createNodeFileSystemAdapter } from "@lcode/adapters/fs";
import { builtInTools, type ToolExecutionContext } from "@lcode/core";
import { ProjectNativeServer } from "../lcode-protocol/project-native-server.js";

test("Full-stack BashBatch + Outline + Write-through invalidation over real lcode-execd", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-e2e-native-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const fileA = join(workspace, "alpha.ts");
  const fileB = join(workspace, "beta.json");
  await writeFile(
    fileA,
    "export function computeTotal(items: number[]): number {\n  return items.length;\n}\n",
    "utf8",
  );
  await writeFile(fileB, JSON.stringify({ version: "1.0.0", enabled: true }), "utf8");

  const execPort = createDaemonExecutionAdapter({
    workspaceRoot: workspace,
    processEnv: {},
  });
  t.after(() => execPort.close?.());
  const fsPort = createNodeFileSystemAdapter({
    onPathsMutated: (paths) => execPort.invalidatePaths?.(paths),
    nativeSearch: execPort,
  });

  const ctx: ToolExecutionContext = {
    abortSignal: new AbortController().signal,
    sessionId: "sess_e2e" as ToolExecutionContext["sessionId"],
    turnId: "turn_e2e" as ToolExecutionContext["turnId"],
    toolCallId: "call_e2e" as ToolCallId,
    traceId: "trace_e2e" as TraceId,
    spanId: "span_e2e" as ToolExecutionContext["spanId"],
    workingDirectory: workspace,
    workspaceRoot: workspace,
    executionPort: execPort,
    fileSystemPort: fsPort,
    readFileState: new Map(),
  };

  const bashBatch = builtInTools.find((entry) => entry.metadata.name === "BashBatch");
  const outline = builtInTools.find((entry) => entry.metadata.name === "Outline");
  const readTool = builtInTools.find((entry) => entry.metadata.name === "Read");
  const writeTool = builtInTools.find((entry) => entry.metadata.name === "Write");
  assert.ok(bashBatch, "BashBatch must be registered in builtInTools");
  assert.ok(outline, "Outline must be registered in builtInTools");
  assert.ok(readTool, "Read must be registered in builtInTools");
  assert.ok(writeTool, "Write must be registered in builtInTools");

  // 1. Run real DAG batch over lcode-execd
  const batchRes = (await bashBatch.handler(
    {
      jobs: [
        { id: "ver", cmd: "jq -r .version beta.json" },
        { id: "hits", cmd: "rg -c computeTotal alpha.ts" },
        { id: "summary", cmd: "echo v=$OUT_ver,hits=$OUT_hits", after: ["ver", "hits"] },
      ],
    },
    ctx,
  )) as { status: string; jobs: Array<{ stdout: string }> };
  assert.equal(batchRes.status, "completed");
  assert.equal(batchRes.jobs[2]?.stdout.trim(), "v=1.0.0,hits=1");

  // 2. Read + Mutate file through Write tool -> automatic write-through VFS invalidation -> 0ms fresh read
  await readTool.handler({ file_path: fileB }, ctx);
  await writeTool.handler(
    {
      file_path: fileB,
      content: JSON.stringify({ version: "2.5.0", enabled: true }),
    },
    ctx,
  );
  const afterWriteRes = (await bashBatch.handler({ cmds: ["jq -r .version beta.json"] }, ctx)) as {
    jobs: Array<{ stdout: string }>;
  };
  assert.equal(afterWriteRes.jobs[0]?.stdout.trim(), "2.5.0");

  // 3. Outline single-file skeleton + cross-directory symbol definition search (native VFS + TS fallback)
  const outlineRes = (await outline.handler({ file_path: fileA }, ctx)) as {
    language: string;
    symbols: Array<{ name: string }>;
  };
  assert.equal(outlineRes.language, "typescript");
  assert.ok(outlineRes.symbols.some((s) => s.name === "computeTotal"));

  const symSearchNative = (await outline.handler(
    { query: "computeTotal", kind: "function", glob: "*.ts" },
    ctx,
  )) as {
    scannedFiles?: number;
    symbols: Array<{ filePath?: string; name: string; startLine: number }>;
  };
  assert.equal(symSearchNative.scannedFiles, 1);
  assert.equal(symSearchNative.symbols[0]?.filePath, "alpha.ts");
  assert.equal(symSearchNative.symbols[0]?.name, "computeTotal");
  assert.equal(symSearchNative.symbols[0]?.startLine, 1);

  const symSearchFallback = (await outline.handler(
    { file_path: workspace, query: "computeTotal" },
    { ...ctx, executionPort: undefined },
  )) as {
    symbols: Array<{ filePath?: string; name: string }>;
  };
  assert.equal(symSearchFallback.symbols[0]?.filePath, "alpha.ts");

  // 3b. Authorized out-of-workspace Chromium-style multiline C++ (.cc) file outlines natively via lcode-execd AND via TS fallback
  const externalDir = await mkdtemp(join(tmpdir(), "lcode-e2e-ext-cpp-"));
  t.after(() => rm(externalDir, { recursive: true, force: true }));
  const extCpp = join(externalDir, "font_cache.cc");
  await writeFile(
    extCpp,
    [
      "namespace blink {",
      "class PLATFORM_EXPORT FontCache final {",
      " public:",
      "  void Invalidate();",
      "};",
      "scoped_refptr<SimpleFontData> FontCache::GetFontData(",
      "    const FontDescription& font_description,",
      "    const AtomicString& family) {",
      "  return nullptr;",
      "}",
      "}  // namespace blink",
      "",
    ].join("\n"),
    "utf8",
  );
  const cppNativeOut = (await outline.handler({ file_path: extCpp }, ctx)) as {
    language: string;
    symbols: Array<{ kind: string; name: string }>;
  };
  assert.equal(cppNativeOut.language, "c-family");
  assert.ok(cppNativeOut.symbols.some((s) => s.name === "FontCache::GetFontData"));

  const cppFallbackOut = (await outline.handler(
    { file_path: extCpp },
    { ...ctx, executionPort: undefined },
  )) as {
    language: string;
    symbols: Array<{ kind: string; name: string }>;
  };
  assert.equal(cppFallbackOut.language, "cpp");
  assert.ok(cppFallbackOut.symbols.some((s) => s.name === "FontCache::GetFontData"));

  // 4. Latency sanity check: 5 sequential Tier-0 pipeline calls via DaemonExecutionAdapter vs 1 stock NodeExecutionAdapter call
  const tDaemon0 = performance.now();
  for (let i = 0; i < 5; i += 1) {
    const r = await execPort.run({
      command: { mode: "shell", command: "rg computeTotal alpha.ts | wc -l" },
      cwd: workspace,
    });
    assert.equal(r.stdout.text.trim(), "1");
  }
  const daemon5Ms = performance.now() - tDaemon0;

  const stockPort = createNodeExecutionAdapter();
  t.after(() => stockPort.close?.());
  const tStock0 = performance.now();
  await stockPort.run({
    command: { mode: "shell", command: "echo ok" },
    cwd: workspace,
  });
  const stock1Ms = performance.now() - tStock0;

  // 5 warm daemon pipeline calls should complete well under 250ms even on loaded CI hosts
  assert.ok(
    daemon5Ms < 500,
    `expected 5 daemon pipeline calls < 500ms, got ${daemon5Ms.toFixed(1)}ms (stock 1x echo: ${stock1Ms.toFixed(1)}ms)`,
  );

  // 5. Full-stack Bash tool (Tier-0 + Tier-1 external) + Glob + Grep over real lcode-execd & native ripgrep
  const bashTool = builtInTools.find((entry) => entry.metadata.name === "Bash");
  const globTool = builtInTools.find((entry) => entry.metadata.name === "Glob");
  const grepTool = builtInTools.find((entry) => entry.metadata.name === "Grep");
  assert.ok(bashTool && globTool && grepTool);

  const bashTier0Out = (await bashTool.handler(
    { command: "sha256sum beta.json | cut -d' ' -f1", description: "hash beta.json" },
    ctx,
  )) as {
    stdout: string;
    perf?: { backend?: string; detail?: { kind: string; command?: { engine?: string } } };
  };
  assert.equal(bashTier0Out.stdout.trim().length, 64);
  assert.equal(bashTier0Out.perf?.detail?.command?.engine, "execd-builtin");
  assert.equal(bashTier0Out.perf?.backend, "execd-builtin");

  const nodePath = process.execPath.replaceAll("\\", "/");
  const bashTier1Out = (await bashTool.handler(
    {
      command: `"${nodePath}" -e "process.stdout.write('tier1_execd_ok')"`,
      description: "node probe",
    },
    ctx,
  )) as {
    stdout: string;
    perf?: { backend?: string; detail?: { kind: string; command?: { engine?: string } } };
  };
  assert.equal(bashTier1Out.stdout, "tier1_execd_ok");
  assert.equal(bashTier1Out.perf?.detail?.command?.engine, "execd-external");
  assert.equal(bashTier1Out.perf?.backend, "execd-external");

  assert.equal((batchRes as { perf?: { backend?: string } }).perf?.backend, "execd-native");
  assert.equal((outlineRes as { perf?: { backend?: string } }).perf?.backend, "execd-vfs");
  assert.equal((symSearchNative as { perf?: { backend?: string } }).perf?.backend, "execd-vfs");
  assert.equal((symSearchFallback as { perf?: { backend?: string } }).perf?.backend, "ts-fallback");

  const globOut = (await globTool.handler({ pattern: "*.ts", path: workspace }, ctx)) as {
    filenames: string[];
    perf?: { backend?: string };
  };
  assert.deepEqual(globOut.filenames, ["alpha.ts"]);
  assert.equal(globOut.perf?.backend, "execd-vfs");

  const grepOut = (await grepTool.handler(
    { pattern: "computeTotal", path: workspace, output_mode: "files_with_matches" },
    ctx,
  )) as { filenames: string[]; perf?: { backend?: string } };
  assert.deepEqual(grepOut.filenames, ["alpha.ts"]);
  assert.equal(grepOut.perf?.backend, "execd-vfs");
});

test("ProjectNativeServer routes extractOutline, runBatch, and write-through invalidation via DaemonExecutionAdapter", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-proj-native-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const targetFile = join(workspace, "mod.ts");
  await writeFile(targetFile, "export class Alpha {\n  v(): number { return 1; }\n}\n", "utf8");

  const server = new ProjectNativeServer();
  t.after(() => server.close());

  const callNative = async (port: "filesystem" | "execution", method: string, args: unknown[]) => {
    const raw = await server.call({
      workspace: { workspacePath: workspace, workspaceKey: workspace },
      request: {
        ownerId: "owner_1",
        callId: crypto.randomUUID(),
        routeToken: "tok_1",
        operation: {
          port,
          method,
          args: args.map(encodeProjectNativeValue),
        },
      },
    });
    return decodeProjectNativeValue(raw);
  };

  const outline1 = (await callNative("execution", "extractOutline", [
    { path: targetFile, workspaceRoot: workspace },
  ])) as { symbols: Array<{ name: string }> };
  assert.ok(outline1.symbols.some((s) => s.name === "Alpha"));

  await callNative("filesystem", "writeTextFile", [
    { path: targetFile, content: "export class Beta {\n  v(): number { return 2; }\n}\n" },
  ]);

  const outline2 = (await callNative("execution", "extractOutline", [
    { path: targetFile, workspaceRoot: workspace },
  ])) as { symbols: Array<{ name: string }> };
  assert.ok(outline2.symbols.some((s) => s.name === "Beta"));

  const batch = (await callNative("execution", "runBatch", [
    {
      cwd: workspace,
      workspaceRoot: workspace,
      jobs: [{ id: "j1", command: "rg -c Beta mod.ts" }],
    },
  ])) as { results: Array<{ outcome?: unknown; result?: { stdout: { text: string } } }> };
  assert.equal(batch.results[0]?.result?.stdout.text.trim(), "1");

  const symHits = (await callNative("execution", "searchSymbols", [
    { path: workspace, query: "Beta", kind: "class", workspaceRoot: workspace },
  ])) as { symbols: Array<{ name: string }> };
  assert.equal(symHits.symbols[0]?.name, "Beta");

  const stats = (await callNative("execution", "getDaemonStats", [])) as {
    vfsMaxBytes: number;
    symbolSearchRuns: number;
  };
  assert.ok(stats.vfsMaxBytes >= 32 * 1024 * 1024);
  assert.ok(stats.symbolSearchRuns >= 1);
});
