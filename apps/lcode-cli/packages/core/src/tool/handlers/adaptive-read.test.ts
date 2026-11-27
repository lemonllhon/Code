import assert from "node:assert/strict";
import test from "node:test";
import { resolve, join } from "node:path";
import {
  ReadInputSchema,
  ReadOutputSchema,
  createFileSystemError,
  type FileSystemPort,
  type FileSystemReadTextRangeRequest,
  type ReadTextOutput,
} from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import { createReadFileStateMetadata } from "../read-file-state-metadata.js";
import { readToolEntry } from "./read.js";
import { createRuntimeToolResultEntry } from "../../agent/message-history.js";
import { markFoldedReadRangesForReplay } from "../../runtime/helpers/compact-post-reminders.js";
import { appendHookAdditionalContexts } from "../executor/result-serialization.js";

const ROOT = resolve("adaptive-fixture");
const FILE = join(ROOT, "component.ts");
function fixture(content: string, hasRevision = true) {
  const calls: FileSystemReadTextRangeRequest[] = [];
  const revision = { id: "fixture-v1", mtimeMs: 10, sizeBytes: Buffer.byteLength(content) };
  const context = {
    toolCallId: "fixture",
    sessionId: "fixture",
    traceId: "fixture",
    workingDirectory: ROOT,
    workspaceRoot: ROOT,
    runtimeScope: "main",
    readFileState: new Map(),
    fileSystemPort: {
      stat: async () => ({
        path: FILE,
        kind: "file",
        sizeBytes: revision.sizeBytes,
        mtimeMs: revision.mtimeMs,
        revision: hasRevision ? revision : undefined,
      }),
      readTextFileRange: async (request: FileSystemReadTextRangeRequest) => {
        calls.push(request);
        if (request.maxBytes !== undefined && revision.sizeBytes > request.maxBytes)
          throw createFileSystemError({ code: "too_large", message: "fixture file guard" });
        const lines = content.split("\n");
        const offset = request.offsetLine ?? 0;
        const selected = lines.slice(
          offset,
          request.limitLines === undefined ? undefined : offset + request.limitLines,
        );
        return {
          path: FILE,
          content: selected.join("\n"),
          encoding: "utf8",
          truncated: false,
          startLine: offset + 1,
          lineCount: selected.length,
          totalLines: lines.length,
          bytesRead: revision.sizeBytes,
          sizeBytes: revision.sizeBytes,
          revision: hasRevision ? revision : undefined,
        };
      },
    } as FileSystemPort,
  } as ToolExecutionContext;
  return {
    context,
    calls,
    run: (input: Record<string, unknown> = {}) =>
      readToolEntry.handler({ file_path: FILE, ...input }, context) as Promise<ReadTextOutput>,
  };
}

test("the same explicit Read returns its body after folding with hooks or no revision", async () => {
  const content = Array.from({ length: 270 }, (_, index) => `export const item${index} = 10;`).join(
    "\n",
  );
  for (const kind of ["normal", "hook", "no-revision"]) {
    const { context, run, calls } = fixture(content, kind !== "no-revision");
    const metadata: Parameters<
      NonNullable<ToolExecutionContext["recordReadFileStateMetadata"]>
    >[0][] = [];
    context.recordReadFileStateMetadata = (entry) => metadata.push(entry);
    const input = { offset: 1, limit: 270 };
    const first = await run(input);
    const modelContent = String(readToolEntry.formatModelContent!(first));
    const final =
      kind === "hook"
        ? appendHookAdditionalContexts(
            {
              content: modelContent,
              modelContent,
              originalBytes: modelContent.length,
              returnedBytes: modelContent.length,
              truncated: false,
              budgetStrategy: "truncate",
            },
            ["fixture hook"],
            readToolEntry,
          ).modelContent!
        : modelContent;
    const result = createRuntimeToolResultEntry(context.toolCallId, "Read", final, false, {
      readFileState: metadata[0],
    });
    assert.equal(Boolean(result.readFile), kind !== "no-revision", kind);
    assert.equal((await run(input)).type, "file_unchanged", kind);
    markFoldedReadRangesForReplay(
      context.readFileState!,
      [result],
      [],
      new Set([context.toolCallId]),
    );
    assert.equal((await run(input)).type, "text", kind);
    assert.equal(calls.length, 2, kind);
  }
});

test("a different port revision bypasses the cache with the same timestamp and size", async (t) => {
  const { context, run, calls } = fixture("first");
  const fs = context.fileSystemPort!;
  await run({ limit: 1 });
  assert.equal((await run({ limit: 1 })).type, "file_unchanged");
  const previousStat = await fs.stat({ path: FILE });
  t.mock.method(fs, "stat", async () => ({
    ...previousStat,
    revision: { ...previousStat.revision!, id: "fixture-v2" },
  }));
  const changed = await run({ limit: 1 });
  assert.equal(changed.type, "text");
  assert.equal(calls.length, 2);
});

test("adaptive short and 450-line coherent files complete in one call without a 200-line cap", async () => {
  for (const count of [80, 450]) {
    const content = Array.from({ length: count }, (_, i) => `const value${i} = ${i};`).join("\n");
    const f = fixture(content);
    const out = await f.run();
    assert.equal(out.content, content);
    assert.equal(out.numLines, count);
    assert.equal(out.selection?.reachedEOF, true);
    assert.equal(out.selection?.ioReadCount, 1);
    assert.equal(f.calls.length, 1);
    assert.equal(out.bytesRead, Buffer.byteLength(content));
    assert.equal(ReadOutputSchema.safeParse(out).success, true);
  }
});

test("focus in a large file is included in one local read with truthful range, revision and continuation", async () => {
  const content = Array.from(
    { length: 4000 },
    (_, i) => `const value${i} = "${"x".repeat(38)}";`,
  ).join("\n");
  const f = fixture(content);
  const out = await f.run({ focus_line: 2700 });
  assert.ok(out.content.includes("value2699"));
  assert.ok(out.content.length < content.length / 2);
  assert.ok(out.startLine > 1);
  assert.equal(out.selection?.reachedEOF, false);
  assert.equal(out.selection?.nextOffset, out.startLine + out.numLines);
  assert.equal(f.calls.length, 1);
  assert.equal(out.truncatedByTokenCap, undefined);
  const state = [...f.context.readFileState!.values()].at(-1)!;
  assert.equal(state.offset, out.startLine);
  assert.equal(state.limit, out.numLines);
  assert.equal(state.revisionId, "fixture-v1");
  const meta = createReadFileStateMetadata({
    completedAt: new Date(),
    output: out,
    readFileState: f.context.readFileState,
    toolInput: { file_path: FILE, focus_line: 2700 },
    toolName: "Read",
  });
  assert.equal(meta?.offset, out.startLine);
  assert.equal(meta?.limit, out.numLines);
  assert.equal(meta?.isPartialView, false);
  assert.match(String(readToolEntry.formatModelContent!(out)), /lines|Lines/);
});

test("explicit range is exact while full bypasses automatic selection, and mode changes cannot hit another range cache", async () => {
  const content = Array.from({ length: 1300 }, (_, i) => `line${i} ${"a".repeat(40)}`).join("\n");
  const f = fixture(content);
  const range = await f.run({ offset: 500, limit: 3 });
  assert.equal(range.content, content.split("\n").slice(499, 502).join("\n"));
  const auto = await f.run({ focus_line: 1100 });
  assert.ok(auto.content.includes("line1099"));
  const full = await f.run({ read_mode: "full" });
  assert.equal(full.content, content);
  assert.equal(full.selection?.mode, "full");
  assert.equal(f.calls.length, 3);
});

test("adjacent auto follow-up expands from existing same-version range without additional model or filesystem calls", async () => {
  const content = Array.from({ length: 3000 }, (_, i) => `const n${i} = '${"x".repeat(45)}';`).join(
    "\n",
  );
  const f = fixture(content);
  const first = await f.run({ focus_line: 700 });
  const second = await f.run({ focus_line: first.startLine + first.numLines });
  assert.ok(second.content.length > first.content.length);
  assert.equal(f.calls.length, 2);
  assert.equal(second.selection?.reason, "adjacent_followup");
});

test("actual read revision wins over earlier stat and generated long lines retain token partial protection", async () => {
  const f = fixture("x".repeat(150000));
  const out = await f.run();
  assert.equal(out.truncatedByTokenCap, true);
  assert.equal([...f.context.readFileState!.values()].at(-1)?.isPartialView, true);
  const g = fixture("current body");
  const original = g.context.fileSystemPort!.readTextFileRange;
  g.context.fileSystemPort!.readTextFileRange = async (...args) => ({
    ...(await original(...args)),
    revision: { id: "actual-read", mtimeMs: 20, sizeBytes: 12 },
  });
  await g.run();
  assert.equal([...g.context.readFileState!.values()].at(-1)?.revisionId, "actual-read");
});

test("text mode inputs are strict, incompatible explicit intent is rejected, old input remains legal", () => {
  assert.equal(ReadInputSchema.safeParse({ file_path: FILE }).success, true);
  for (const input of [
    { read_mode: "full", offset: 1 },
    { focus_line: 2, limit: 10 },
    { read_mode: "full", focus_line: 2 },
    { read_mode: "other" },
    { focus_line: 0 },
    { unknown: true },
    { file_path: "fixture.png", read_mode: "auto" },
  ])
    assert.equal(
      ReadInputSchema.safeParse({ file_path: FILE, ...input }).success,
      false,
      JSON.stringify(input),
    );
});

test("cancellation reaches original IO without hidden retries", async () => {
  const f = fixture("content");
  const controller = new AbortController();
  controller.abort();
  f.context.abortSignal = controller.signal;
  await assert.rejects(f.run());
  assert.equal(f.calls.length, 0);
});

test("accumulated context does not shrink a coherent file into supplementary pages", async () => {
  const content = Array.from(
    { length: 500 },
    (_, i) => `const value${i} = '${"x".repeat(38)}';`,
  ).join("\n");
  const f = fixture(content);
  f.context.readBudget = { readCharacters: 80000 };
  const out = await f.run();
  assert.equal(out.content, content);
  assert.equal(f.calls.length, 1);
});

test("focus beyond implicit file cap uses a bounded candidate while full retains the size guard", async () => {
  const content = Array.from({ length: 10000 }, (_, i) => `line${i} ${"x".repeat(50)}`).join("\n");
  const f = fixture(content);
  const out = await f.run({ focus_line: 8500 });
  assert.ok(out.content.includes("line8499"));
  assert.equal(f.calls[0]?.limitLines, 2000);
  assert.equal(f.calls.length, 1);
  assert.equal(out.bytesRead, Buffer.byteLength(content));
  await assert.rejects(f.run({ read_mode: "full" }));
  await assert.rejects(fixture("short").run({ focus_line: 10 }));
});

test("dense leading context cannot consume the output budget before the known focus", async () => {
  const content = `${"x".repeat(90000)}\nconst focus = true;\n${"const nearby = 1;\n".repeat(500)}`;
  const f = fixture(content);
  const out = await f.run({ focus_line: 2 });
  assert.ok(out.content.includes("const focus = true;"));
  assert.equal(out.truncatedByTokenCap, undefined);
  assert.equal(f.calls.length, 1);
});
