import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BashBatchInputJsonSchema,
  OutlineInputJsonSchema,
  PermissionCapabilityGroup,
  WebFetchInputJsonSchema,
  type ExecutionPort,
  type ExecutionRequest,
  type ExecutionResult,
  type FileSystemPort,
  type PermissionRuleset,
  type ToolCallId,
  type TraceId,
} from "@lcode/contracts";
import { getPermissionRequestPreview } from "@lcode/shared";
import { matchesProjectRules } from "../../permission/project-rules.js";
import { formatExploreAllowedToolsForAgentDescription } from "../../subagent/explore-tools.js";
import { createBuiltInExploreAgentProfile } from "../../subagent/profile.js";
import { hookMatcherToolNamesForTool } from "../compat.js";
import {
  distillCommandOutput,
  stripAnsiAndSpinnerNoise,
  truncateUtf8AndCloseCodeFences,
} from "../distiller/index.js";
import type { ToolExecutionContext } from "../types.js";
import { bashBatchToolEntry, formatBashBatchModelContent } from "./bash-batch.js";
import { outlineToolEntry, formatOutlineModelContent } from "./outline.js";
import { clearWebFetchCacheForTests, webFetchToolEntry } from "./webfetch.js";
import { putWebFetchCache } from "./webfetch-cache.js";

function assertNoSchemaCombinators(schema: unknown, label: string): void {
  const json = JSON.stringify(schema);
  assert.ok(!json.includes('"anyOf"'), `${label} must not emit anyOf`);
  assert.ok(!json.includes('"oneOf"'), `${label} must not emit oneOf`);
}

function makeToolContext(params: {
  workspace: string;
  executionPort?: ExecutionPort;
  fileSystemPort?: FileSystemPort;
}): ToolExecutionContext {
  return {
    abortSignal: new AbortController().signal,
    sessionId: "sess_test" as ToolExecutionContext["sessionId"],
    turnId: "turn_test" as ToolExecutionContext["turnId"],
    toolCallId: "call_test" as ToolCallId,
    traceId: "trace_test" as TraceId,
    spanId: "span_test" as ToolExecutionContext["spanId"],
    workingDirectory: params.workspace,
    workspaceRoot: params.workspace,
    executionPort: params.executionPort,
    fileSystemPort: params.fileSystemPort,
  };
}

function makeOkExecResult(text: string, exitCode = 0): ExecutionResult {
  const now = new Date();
  return {
    status: exitCode === 0 ? "completed" : "failed",
    exitCode,
    stdout: { text, bytes: Buffer.byteLength(text, "utf8"), truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    durationMs: 1,
    timedOut: false,
    cancelled: false,
    startedAt: now,
    completedAt: now,
  };
}

test("BashBatch, Outline, and WebFetch JSON schemas remain flat with zero anyOf/oneOf", () => {
  assertNoSchemaCombinators(BashBatchInputJsonSchema, "BashBatchInputJsonSchema");
  assertNoSchemaCombinators(OutlineInputJsonSchema, "OutlineInputJsonSchema");
  assertNoSchemaCombinators(WebFetchInputJsonSchema, "WebFetchInputJsonSchema");
});

test("OutputDistiller strips ANSI/spinner CR, folds large passing runs, preserves failures, and closes fences", () => {
  const rawSpinner = "\u001B[32mDownloading 10%\u001B[0m\rDownloading 50%\rDone!\r\nNext line";
  assert.equal(stripAnsiAndSpinnerNoise(rawSpinner), "Done!\nNext line");

  const passingLines = Array.from(
    { length: 80 },
    (_, i) => ` ✓ src/module-${i}.test.ts (12 tests) 14ms`,
  );
  const bigLog = [
    " RUN  v2.1.0",
    ...passingLines,
    " ❯ src/broken.test.ts (1 test | 1 failed)",
    "   × rejects unauthorized token",
    "     AssertionError: expected 200 to deeply equal 401",
    "       at src/broken.test.ts:44:12",
  ].join("\n");

  const distilled = distillCommandOutput(bigLog, {
    minBytesToFoldPassingTests: 1_024,
    minContiguousPassingRun: 8,
  });
  assert.equal(distilled.distilled, true);
  assert.ok(distilled.collapsedLines >= 70);
  assert.match(distilled.text, /collapsed \d+ passing test lines/u);
  assert.match(distilled.text, /src\/broken\.test\.ts/u);
  assert.match(distilled.text, /AssertionError: expected 200 to deeply equal 401/u);

  const fenced =
    "Header\n```ts\nconst x = '你好世界';\nconst y = '很长的一段中文测试文本用于截断边界验证';\n```";
  const cut = truncateUtf8AndCloseCodeFences(fenced, 80);
  assert.equal(cut.truncated, true);
  assert.ok(!cut.text.includes("\uFFFD"), "must not split UTF-8 multibyte character");
  assert.equal((cut.text.match(/^```/gmu) ?? []).length % 2, 0, "code fence must be closed");
});

test("BashBatch evaluates per-subcommand permissions and executes parallel + DAG jobs with $OUT_<id>", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-bash-batch-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const roCap = bashBatchToolEntry.resolvePermissionCapability!(
    { cmds: ["cat a.txt", "wc -l b.txt"] },
    { workingDirectory: workspace, workspaceRoot: workspace },
  );
  assert.equal(roCap?.readOnly, true);
  assert.equal(roCap?.needsApproval, false);
  assert.equal(roCap?.concurrentSafe, true);

  const rwCap = bashBatchToolEntry.resolvePermissionCapability!(
    { cmds: ["cat a.txt", "rm -rf b.txt"] },
    { workingDirectory: workspace, workspaceRoot: workspace },
  );
  assert.equal(rwCap, undefined, "batch containing a mutating command must require approval");

  const fakeExecPort: ExecutionPort = {
    async run(request: ExecutionRequest) {
      const cmd = request.command.mode === "shell" ? request.command.command : request.command.file;
      if (cmd === "wc -l < b.txt") return makeOkExecResult("3\n", 0);
      if (cmd.startsWith("echo lines:")) {
        return makeOkExecResult(`lines:${request.env?.set?.OUT_count_b ?? "missing"}\n`, 0);
      }
      if (cmd.startsWith("cat missing")) return makeOkExecResult("No such file\n", 1);
      return makeOkExecResult("unexpected\n", 0);
    },
  };
  const ctx = makeToolContext({ workspace, executionPort: fakeExecPort });

  const out = (await bashBatchToolEntry.handler(
    {
      jobs: [
        { id: "count_b", cmd: "wc -l < b.txt" },
        { id: "use_prev", cmd: "echo lines:$OUT_count_b", after: ["count_b"] },
        { id: "fail_step", cmd: "cat missing_file_xyz.txt" },
        { id: "skipped_step", cmd: "echo never", after: ["fail_step"] },
      ],
      max_output_bytes: 4_096,
    },
    ctx,
  )) as {
    status: string;
    succeededJobs: number;
    failedJobs: number;
    skippedJobs: number;
    jobs: Array<{ id: string; status: string; stdout: string }>;
  };

  assert.equal(out.status, "partial_failure");
  assert.equal(out.succeededJobs, 2);
  assert.equal(out.failedJobs, 1);
  assert.equal(out.skippedJobs, 1);
  assert.equal(out.jobs[1]?.stdout.trim(), "lines:3");
  assert.equal(out.jobs[3]?.status, "skipped");

  const formatted = String(formatBashBatchModelContent(out));
  assert.match(formatted, /\[BashBatch partial_failure: 2\/4 succeeded/u);
  assert.match(formatted, /lines:3/u);
});

test("Outline extracts symbols via ExecutionPort and falls back cleanly on remote Proxy ports", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-outline-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const sampleFile = join(workspace, "engine.ts");
  await writeFile(
    sampleFile,
    [
      "export interface RunnerOptions {",
      "  concurrency: number;",
      "}",
      "",
      "export class BatchRunner {",
      "  async execute(): Promise<number> {",
      "    return 7;",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const fsPort = {
    async readTextFile(req: { path: string }) {
      const content = await readFile(req.path, "utf8");
      return {
        path: req.path,
        content,
        encoding: "utf-8" as const,
        lineEnding: "lf" as const,
        sizeBytes: Buffer.byteLength(content, "utf8"),
        mtimeMs: Date.now(),
      };
    },
  } as unknown as FileSystemPort;

  const nativeExecPort: ExecutionPort = {
    async run() {
      return makeOkExecResult("");
    },
    async extractOutline() {
      return {
        language: "typescript",
        totalLines: 10,
        durationMs: 0,
        symbols: [
          {
            kind: "interface",
            name: "RunnerOptions",
            signature: "export interface RunnerOptions",
            startLine: 1,
            endLine: 3,
          },
          {
            kind: "class",
            name: "BatchRunner",
            signature: "export class BatchRunner",
            startLine: 5,
            endLine: 9,
          },
        ],
      };
    },
  };

  const nativeOut = await outlineToolEntry.handler(
    { file_path: sampleFile },
    makeToolContext({ workspace, executionPort: nativeExecPort, fileSystemPort: fsPort }),
  );
  const text1 = String(formatOutlineModelContent(nativeOut));
  assert.match(text1, /RunnerOptions/u);
  assert.match(text1, /BatchRunner/u);

  const remoteProxyExec = new Proxy({} as ExecutionPort, {
    get: () => async () => {
      throw new Error("Unsupported remote projectNative method: extractOutline");
    },
  });
  const fallbackOut = await outlineToolEntry.handler(
    { file_path: sampleFile },
    makeToolContext({ workspace, executionPort: remoteProxyExec, fileSystemPort: fsPort }),
  );
  const text2 = String(formatOutlineModelContent(fallbackOut));
  assert.match(text2, /RunnerOptions/u);
  assert.match(text2, /BatchRunner/u);
});

test("WebFetch supports zero-LLM structural map and section drill-down from cache", async (t) => {
  clearWebFetchCacheForTests();
  t.after(() => clearWebFetchCacheForTests());

  const url = "https://docs.example.com/guide";
  const largeMarkdown = [
    "# System Architecture",
    "Overview paragraph explaining core concepts.",
    ...Array.from({ length: 60 }, (_, i) => `Intro detail line ${i + 1}.`),
    "## Authentication Flow",
    "Use bearer tokens with HMAC signatures.",
    "```ts",
    "export function signToken(secret: string) { return secret; }",
    "```",
    ...Array.from({ length: 60 }, (_, i) => `Auth detail line ${i + 1}.`),
    "## Rate Limits",
    "| Tier | RPS |",
    "| --- | --- |",
    "| Pro | 500 |",
  ].join("\n");

  putWebFetchCache(url, {
    bytes: Buffer.byteLength(largeMarkdown, "utf8"),
    sizeBytes: Buffer.byteLength(largeMarkdown, "utf8"),
    content: largeMarkdown,
    contentType: "text/markdown",
    finalUrl: url,
    redirects: [],
    status: 200,
    statusText: "OK",
  });

  const ctx = makeToolContext({ workspace: tmpdir() });

  const mapRes = (await webFetchToolEntry.handler({ url }, ctx)) as {
    result: string;
    cacheHit: boolean;
  };
  assert.equal(mapRes.cacheHit, true);
  assert.ok(Buffer.byteLength(mapRes.result, "utf8") <= 8_800);
  assert.match(mapRes.result, /\[H1\] System Architecture/u);
  assert.match(mapRes.result, /\[H2\] Authentication Flow/u);
  assert.match(mapRes.result, /\[H2\] Rate Limits/u);

  const sectionRes = (await webFetchToolEntry.handler(
    { url, mode: "section", section: "Authentication Flow" },
    ctx,
  )) as { result: string };
  assert.match(sectionRes.result, /HMAC signatures/u);
  assert.match(sectionRes.result, /signToken/u);
  assert.doesNotMatch(sectionRes.result, /\| Pro \| 500 \|/u);
});

test("BashBatch prefers single-frame runBatch RPC and falls back only before dispatch", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-batch-rpc-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  let runCalls = 0;
  let batchCalls = 0;
  const nativeBatchPort: ExecutionPort = {
    async run() {
      runCalls += 1;
      return makeOkExecResult("fallback\n");
    },
    async runBatch(req) {
      batchCalls += 1;
      return {
        durationMs: 2,
        results: req.jobs.map((j) => ({
          id: j.id,
          command: j.command,
          skipped: false,
          result: makeOkExecResult(`batch:${j.id}\n`),
        })),
      };
    },
  };

  const out1 = (await bashBatchToolEntry.handler(
    { cmds: ["echo one", "echo two"] },
    makeToolContext({ workspace, executionPort: nativeBatchPort }),
  )) as { status: string; jobs: Array<{ stdout: string }> };
  assert.equal(out1.status, "completed");
  assert.equal(batchCalls, 1);
  assert.equal(runCalls, 0);
  assert.equal(out1.jobs[0]?.stdout.trim(), "batch:c1");
  assert.equal(out1.jobs[1]?.stdout.trim(), "batch:c2");

  const throwingBatchPort: ExecutionPort = {
    async run(req) {
      runCalls += 1;
      const cmd = req.command.mode === "shell" ? req.command.command : req.command.file;
      return makeOkExecResult(`wave:${cmd}\n`);
    },
    async runBatch() {
      return undefined;
    },
  };
  const out2 = (await bashBatchToolEntry.handler(
    { cmds: ["echo alpha", "echo beta"] },
    makeToolContext({ workspace, executionPort: throwingBatchPort }),
  )) as { status: string; jobs: Array<{ stdout: string }> };
  assert.equal(out2.status, "completed");
  assert.equal(runCalls, 2);
  assert.equal(out2.jobs[0]?.stdout.trim(), "wave:echo alpha");
});

test("BashBatch inherits Bash project permission rules, hook aliases, and full UI command preview", () => {
  assert.deepEqual(hookMatcherToolNamesForTool("BashBatch"), ["BashBatch", "Bash"]);

  const previewCmds = getPermissionRequestPreview({
    kind: "command",
    title: "BashBatch",
    raw: { input: { cmds: ["git status -s", "rm -rf dist"] } },
  });
  assert.equal(previewCmds.scope, "command");
  assert.equal(previewCmds.command, "git status -s\nrm -rf dist");

  const previewJobs = getPermissionRequestPreview({
    kind: "command",
    title: "BashBatch",
    raw: {
      input: {
        jobs: [
          { id: "check", cmd: "pnpm typecheck" },
          { id: "clean", cmd: "rm -rf build" },
        ],
      },
    },
  });
  assert.equal(previewJobs.command, "pnpm typecheck\nrm -rf build");

  const ruleset: PermissionRuleset = {
    deny: [{ toolName: "Bash", ruleContent: "rm -rf /:*" }],
    allow: [{ toolName: "Bash", ruleContent: "npm test:*" }],
  };
  const capability = {
    permissionCapabilityGroup: PermissionCapabilityGroup.General,
    riskLevel: "high" as const,
    sideEffectScope: "system" as const,
    needsApproval: true,
    readOnly: false,
    destructive: false,
  };

  const denyBatchInput = { cmds: ["npm test", "rm -rf /tmp-danger"] };
  const denyPolicy = bashBatchToolEntry.resolvePermissionRulePolicy!(denyBatchInput);
  assert.equal(
    matchesProjectRules(
      { deny: [{ toolName: "Bash", ruleContent: "rm -rf:*" }] },
      "deny",
      { toolName: "BashBatch", input: denyBatchInput } as Parameters<typeof matchesProjectRules>[2],
      capability,
      denyPolicy,
    ),
    true,
    "Bash deny rule must block BashBatch containing a matching subcommand",
  );

  const mixedAllowInput = { cmds: ["npm test --watch=false", "npm publish"] };
  const mixedPolicy = bashBatchToolEntry.resolvePermissionRulePolicy!(mixedAllowInput);
  assert.equal(
    matchesProjectRules(
      ruleset,
      "allow",
      { toolName: "BashBatch", input: mixedAllowInput } as Parameters<
        typeof matchesProjectRules
      >[2],
      capability,
      mixedPolicy,
    ),
    false,
    "Bash allow rule must not auto-allow a batch with an unallowed mutating command",
  );

  const allAllowedInput = { cmds: ["npm test unit", "npm test integration"] };
  const allAllowedPolicy = bashBatchToolEntry.resolvePermissionRulePolicy!(allAllowedInput);
  assert.equal(
    matchesProjectRules(
      ruleset,
      "allow",
      { toolName: "BashBatch", input: allAllowedInput } as Parameters<
        typeof matchesProjectRules
      >[2],
      capability,
      allAllowedPolicy,
    ),
    true,
  );
});

test("OutputDistiller folds lockfile/minified git diffs while keeping source diffs intact, and Explore exposes Outline + BashBatch", () => {
  const lockHunk = Array.from({ length: 120 }, (_, i) => `+  pkg-${i}: 1.0.${i}`);
  const gitDiff = [
    "diff --git a/src/auth.ts b/src/auth.ts",
    "index 1111111..2222222 100644",
    "--- a/src/auth.ts",
    "+++ b/src/auth.ts",
    "@@ -1,3 +1,4 @@",
    " export function verifyToken(token: string): boolean {",
    "+  if (!token) return false;",
    "   return token.length > 10;",
    " }",
    "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
    "index 3333333..4444444 100644",
    "--- a/pnpm-lock.yaml",
    "+++ b/pnpm-lock.yaml",
    "@@ -10,0 +11,120 @@",
    ...lockHunk,
  ].join("\n");

  const distilled = distillCommandOutput(gitDiff, { minBytesToFoldPassingTests: 512 });
  assert.equal(distilled.distilled, true);
  assert.match(distilled.text, /\+ {2}if \(!token\) return false;/u);
  assert.match(
    distilled.text,
    /distilled generated\/lockfile diff \(pnpm-lock\.yaml\): \+120\/-0 lines/u,
  );
  assert.doesNotMatch(distilled.text, /pkg-99: 1\.0\.99/u);

  const exploreProfile = createBuiltInExploreAgentProfile();
  assert.ok(exploreProfile.tools?.includes("Outline"));
  assert.ok(exploreProfile.tools?.includes("BashBatch"));
  assert.match(formatExploreAllowedToolsForAgentDescription(), /\bOutline\b/u);
  assert.match(formatExploreAllowedToolsForAgentDescription(), /\bBashBatch\b/u);
});

test("OutputDistiller folds Cargo/compiler progress, pnpm spam, and clean Turbo cache replays while preserving warnings and errors", () => {
  const cargoAndTurboLog = [
    "@lcode/shared:build: cache hit, replaying logs 8a9b0c1d",
    "@lcode/shared:build: ",
    "@lcode/shared:build: > @lcode/shared@5.4.0 build",
    "@lcode/shared:build: > tsc -b",
    "@lcode/shared:build: Done in 0.4s",
    "@lcode/ui:typecheck: cache hit, replaying logs 11223344",
    "@lcode/ui:typecheck: src/view.tsx(12,5): error TS2322: Type 'number' is not assignable to type 'string'.",
    "@lcode/ui:typecheck: Failed",
    "@lcode/ui:typecheck: Done",
    "   Downloading crates ...",
    "  Downloaded serde v1.0.210",
    "  Downloaded serde_json v1.0.128",
    "   Compiling proc-macro2 v1.0.86",
    "   Compiling unicode-ident v1.0.13",
    "   Compiling quote v1.0.37",
    "   Compiling syn v2.0.79",
    "   Compiling serde_derive v1.0.210",
    "   Compiling serde v1.0.210",
    "warning: unused variable: `token`",
    "  --> src/lib.rs:42:9",
    "   Compiling execd-protocol v0.1.0",
    "   Compiling execd-vfs v0.1.0",
    "   Compiling execd-os v0.1.0",
    "   Compiling execd-builtins v0.1.0",
    "   Compiling lcode-execd v0.1.0",
    "    Checking lcode-execd v0.1.0",
    "Progress: resolved 120, reused 118, downloaded 2, added 0",
    "Progress: resolved 240, reused 235, downloaded 5, added 0",
    "Progress: resolved 480, reused 470, downloaded 10, added 0",
    "Progress: resolved 720, reused 710, downloaded 10, added 120, done",
  ].join("\n");

  const distilled = distillCommandOutput(cargoAndTurboLog, { minBytesToFoldPassingTests: 256 });
  assert.equal(distilled.distilled, true);
  assert.match(
    distilled.text,
    /@lcode\/shared:build: cache hit, replaying logs 8a9b0c1d \[distilled: 4 cached replay lines\]/u,
  );
  assert.doesNotMatch(distilled.text, /> @lcode\/shared@5\.4\.0 build/u);
  assert.match(distilled.text, /error TS2322: Type 'number' is not assignable/u);
  assert.match(distilled.text, /warning: unused variable: `token`/u);
  assert.match(distilled.text, /\[distilled: collapsed \d+ build progress lines\]/u);
  assert.match(distilled.text, /\[distilled: collapsed 2 package progress lines\]/u);
});

test("BashBatch accepts top-level timeout (including numeric strings), propagates per-job defaults, and resolves outer watchdog budget", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-batch-timeout-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  let observedDefaultTimeoutMs: number | undefined;
  let observedJobTimeouts: Array<number | undefined> = [];
  const execPort: ExecutionPort = {
    async run() {
      return makeOkExecResult("fallback");
    },
    async runBatch(req) {
      observedDefaultTimeoutMs = req.defaultTimeoutMs;
      observedJobTimeouts = req.jobs.map((j) => j.timeoutMs);
      return {
        durationMs: 2,
        results: req.jobs.map((j) => ({
          id: j.id,
          command: j.command,
          skipped: false,
          result: makeOkExecResult(`ok:${j.id}`),
        })),
      };
    },
  };

  // Shorthand `cmds` with stringified `"timeout": "600000"` and `"max_output_bytes": "40000"`
  const rawCmdsInput = {
    cmds: ["echo gate1", "echo gate2"],
    timeout: "600000",
    max_output_bytes: "40000",
    fail_fast: "true",
    description: "并行运行发行门禁验证",
  };
  assert.equal(bashBatchToolEntry.resolveTimeoutBudgetMs!(rawCmdsInput), 600_000);

  const out = (await bashBatchToolEntry.handler(
    rawCmdsInput,
    makeToolContext({ workspace, executionPort: execPort }),
  )) as { status: string; budgetBytes: number; succeededJobs: number };
  assert.equal(out.status, "completed");
  assert.equal(out.succeededJobs, 2);
  assert.equal(out.budgetBytes, 40_000);
  assert.equal(observedDefaultTimeoutMs, 600_000);
  assert.deepEqual(observedJobTimeouts, [600_000, 600_000]);

  // Per-job timeout overrides top-level batch timeout
  const mixedJobsInput = {
    timeout: 180_000,
    jobs: [
      { id: "fast", cmd: "echo fast" },
      { id: "slow", cmd: "echo slow", timeout: "480000" },
    ],
  };
  assert.equal(bashBatchToolEntry.resolveTimeoutBudgetMs!(mixedJobsInput), 480_000);
  await bashBatchToolEntry.handler(
    mixedJobsInput,
    makeToolContext({ workspace, executionPort: execPort }),
  );
  assert.equal(observedDefaultTimeoutMs, 180_000);
  assert.deepEqual(observedJobTimeouts, [180_000, 480_000]);
});

test("BashBatch preserves full stderr within batch budget and reallocates unused stdout quota", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-batch-stderr-budget-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const stdoutText = "v24.14.1\n";
  const stderrText = "fatal: not a git repository (or any of the parent directories): .git\n";
  const execPort: ExecutionPort = {
    async run() {
      return makeOkExecResult("unused");
    },
    async runBatch(req) {
      return {
        durationMs: 5,
        results: req.jobs.map((j) => ({
          id: j.id,
          command: j.command,
          skipped: false,
          result: {
            ...makeOkExecResult(stdoutText),
            stderr: {
              text: stderrText,
              bytes: Buffer.byteLength(stderrText, "utf8"),
              truncated: false,
            },
          },
        })),
      };
    },
  };

  // Regression for sess_01a25a69 MSG #21: 9B stdout + 69B stderr inside 3000B budget must NOT truncate stderr to "f"
  const out = (await bashBatchToolEntry.handler(
    { cmds: ["git status --short --branch; node -v"], max_output_bytes: 3000 },
    makeToolContext({ workspace, executionPort: execPort }),
  )) as {
    truncated: boolean;
    totalOutputBytes: number;
    jobs: Array<{ stdout: string; stderr: string; truncated: boolean }>;
  };
  assert.equal(out.truncated, false);
  assert.equal(out.jobs[0]?.truncated, false);
  assert.equal(out.jobs[0]?.stdout, stdoutText);
  assert.equal(out.jobs[0]?.stderr, stderrText);
  const rendered = String(formatBashBatchModelContent(out));
  assert.match(rendered, /v24\.14\.1/u);
  assert.match(rendered, /fatal: not a git repository/u);
  assert.doesNotMatch(rendered, /\[truncated to batch budget\]/u);

  // Small-budget UTF-8 truncation without code fences must not subtract 48-byte fence reserve
  const smallSlice = truncateUtf8AndCloseCodeFences(stderrText, 47);
  assert.equal(smallSlice.truncated, true);
  assert.equal(smallSlice.text, stderrText.slice(0, 47));
  assert.ok(Buffer.byteLength(smallSlice.text, "utf8") <= 47);

  // Unclosed code fence still closes within maxBytes budget
  const fenced = "```ts\nconst alpha = 1;\nconst beta = 2;\nconst gamma = 3;\n```";
  const fencedSlice = truncateUtf8AndCloseCodeFences(fenced, 32);
  assert.equal(fencedSlice.truncated, true);
  assert.ok(fencedSlice.text.endsWith("\n```"));
  assert.ok(Buffer.byteLength(fencedSlice.text, "utf8") <= 32);
});

test("BashBatch treats trailing sequence rg/diff exitCode=1 without stderr as semantic OK while keeping && failures as ERR", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-batch-semantic-exit-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const makeExitOne = (stderr = ""): ExecutionResult => ({
    ...makeOkExecResult("1:header\n", 1),
    stderr: { text: stderr, bytes: Buffer.byteLength(stderr, "utf8"), truncated: false },
  });

  const execPort: ExecutionPort = {
    async run() {
      return makeExitOne();
    },
    async runBatch(req) {
      return {
        durationMs: 8,
        results: req.jobs.map((j) => ({
          id: j.id,
          command: j.command,
          skipped: false,
          result: j.command.includes("stderr_err") ? makeExitOne("rg: bad flag\n") : makeExitOne(),
        })),
      };
    },
  };

  // 1. `; rg ...` with 0 matches (exitCode=1, empty stderr) -> batch status "completed", rendered `OK(exit=1)`
  const okBatch = (await bashBatchToolEntry.handler(
    {
      cmds: ["sed -n '1,10p' a.ts; rg -n 'nonexistent' a.ts", "git diff --quiet a.ts"],
    },
    makeToolContext({ workspace, executionPort: execPort }),
  )) as { status: string; succeededJobs: number; failedJobs: number };
  assert.equal(okBatch.status, "completed");
  assert.equal(okBatch.succeededJobs, 2);
  assert.equal(okBatch.failedJobs, 0);
  const okRendered = String(formatBashBatchModelContent(okBatch));
  assert.match(okRendered, /\[BashBatch completed: 2\/2 succeeded/u);
  assert.match(okRendered, /\[c1\] OK\(exit=1\)/u);

  // 2. `pnpm test && rg ...` (short-circuited `&&`), `node --test` exit=1, or `rg` with stderr MUST stay failed (`ERR(exit=1)`)
  const failBatch = (await bashBatchToolEntry.handler(
    {
      cmds: ["pnpm test && rg -n 'foo' a.ts", "node --test a.test.mjs", "rg -n 'foo' stderr_err"],
    },
    makeToolContext({ workspace, executionPort: execPort }),
  )) as { status: string; succeededJobs: number; failedJobs: number };
  assert.equal(failBatch.status, "failed");
  assert.equal(failBatch.succeededJobs, 0);
  assert.equal(failBatch.failedJobs, 3);
  const failRendered = String(formatBashBatchModelContent(failBatch));
  assert.match(failRendered, /\[c1\] ERR\(exit=1\)/u);
  assert.match(failRendered, /\[c2\] ERR\(exit=1\)/u);
  assert.match(failRendered, /\[c3\] ERR\(exit=1\)/u);
});

test("BashBatch preserves trailing failure summary when a failing job exceeds output budget", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-batch-preserve-tail-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const preamble = Array.from(
    { length: 65 },
    (_, i) => `[2026-12-11 08:50:44.${String(i).padStart(3, "0")}] [deploy] step-${i} 中文日志输出`,
  ).join("\n");
  const failureTail = [
    "✖ failing tests:",
    "test at scripts/cleanup-remote-deploy.test.mjs:80:1",
    "AssertionError [ERR_ASSERTION]: expected failure reason preserved",
    "  at scripts/cleanup-remote-deploy.test.mjs:83:10",
  ].join("\n");
  const verboseFailure = `${preamble}\n${failureTail}\n`;

  const tailSlice = truncateUtf8AndCloseCodeFences(verboseFailure, 420, { preserveTail: true });
  assert.equal(tailSlice.truncated, true);
  assert.ok(!tailSlice.text.includes("\uFFFD"));
  assert.ok(Buffer.byteLength(tailSlice.text, "utf8") <= 420);
  assert.match(tailSlice.text, /step-0/u);
  assert.match(tailSlice.text, /showing head \+ tail/u);
  assert.match(tailSlice.text, /✖ failing tests:/u);
  assert.match(tailSlice.text, /expected failure reason preserved/u);

  const execPort: ExecutionPort = {
    async run() {
      return makeOkExecResult(verboseFailure, 1);
    },
    async runBatch(req) {
      return {
        durationMs: 12,
        results: req.jobs.map((j) => ({
          id: j.id,
          command: j.command,
          skipped: false,
          result: makeOkExecResult(verboseFailure, 1),
        })),
      };
    },
  };

  const out = (await bashBatchToolEntry.handler(
    {
      cmds: ["pnpm test:remote-assets"],
      max_output_bytes: 1024,
    },
    makeToolContext({ workspace, executionPort: execPort }),
  )) as { truncated: boolean; jobs: Array<{ stdout: string; truncated: boolean }> };
  assert.equal(out.truncated, true);
  assert.equal(out.jobs[0]?.truncated, true);
  assert.match(out.jobs[0]?.stdout ?? "", /step-0/u);
  assert.match(out.jobs[0]?.stdout ?? "", /✖ failing tests:/u);
  assert.match(out.jobs[0]?.stdout ?? "", /expected failure reason preserved/u);
});

test("batch transport loss after a write never replays the command", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "lcode-batch-loss-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const marker = join(workspace, "marker");
  let replay = 0;
  const executionPort: ExecutionPort = {
    async runBatch() {
      await writeFile(marker, "once");
      throw new Error("connection closed");
    },
    async run() {
      replay++;
      return makeOkExecResult("replayed");
    },
  };
  await assert.rejects(
    async () =>
      bashBatchToolEntry.handler(
        { cmds: ["echo marker"] },
        makeToolContext({ workspace, executionPort }),
      ),
    /outcome_unknown/,
  );
  assert.equal(await readFile(marker, "utf8"), "once");
  assert.equal(replay, 0);
});

test("batch invalid or repeated completion IDs never authorize wave fallback", async () => {
  let replays = 0;
  const executionPort: ExecutionPort = {
    async run() {
      replays++;
      return makeOkExecResult("replayed");
    },
    async runBatch(req) {
      return {
        durationMs: 1,
        results: req.jobs.map((job) => ({
          ...job,
          id: "c1",
          skipped: false,
          result: makeOkExecResult("done"),
        })),
      };
    },
  };
  await assert.rejects(
    async () =>
      bashBatchToolEntry.handler(
        { cmds: ["echo a", "echo b"] },
        makeToolContext({ workspace: process.cwd(), executionPort }),
      ),
    /outcome_unknown/,
  );
  assert.equal(replays, 0);
});

test("confirmed batch survives read-state post-processing failure", async () => {
  let replays = 0;
  const port: ExecutionPort = {
    async run() {
      replays++;
      return makeOkExecResult("replayed");
    },
    async runBatch({ jobs }) {
      return {
        durationMs: 1,
        results: jobs.map((job) => ({ ...job, skipped: false, result: makeOkExecResult("done") })),
      };
    },
  };
  const context = makeToolContext({ workspace: process.cwd(), executionPort: port });
  Object.defineProperty(context, "fileSystemPort", {
    get() {
      throw new Error("read state unavailable");
    },
  });
  const output = (await bashBatchToolEntry.handler({ cmds: ["pnpm run format"] }, context)) as {
    status: string;
    jobs: Array<{ stdout: string; stderr: string }>;
  };
  assert.equal(output.status, "completed");
  assert.match(output.jobs[0]!.stdout, /done/);
  assert.match(output.jobs[0]!.stderr, /read state/i);
  assert.equal(replays, 0);
});
