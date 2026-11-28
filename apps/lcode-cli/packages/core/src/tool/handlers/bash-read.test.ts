import type {
  BashOutput,
  ExecutionPort,
  ExecutionRequest,
  ExecutionResult,
  ExecutionRunOptions,
  FileSystemPort,
  ReadOutput,
  SessionEvent,
} from "@lcode/contracts";
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import type { ToolExecutionContext } from "../types.js";
import { createToolExecutor } from "../executor/impl.js";
import { createToolRegistry } from "../registry.js";
import { PermissionService } from "../../permission/service.js";
import { recoveryFile } from "./edit-read-recovery.test-support.js";
import { createBashToolEntry } from "./bash.js";
import { readToolEntry } from "./read.js";
import { buildPostCompactReadStateReminderEntries } from "../../runtime/helpers/compact-post-reminders.js";

function executionContext(patch: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    toolCallId: "handler-call",
    sessionId: "handler-session",
    traceId: "handler-trace",
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    runtimeScope: "main",
    ...patch,
  } as ToolExecutionContext;
}

function executionResult(): ExecutionResult {
  return {
    status: "completed",
    exitCode: 0,
    stdout: { text: "test-output", bytes: 11, truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    durationMs: 3,
    timedOut: false,
    cancelled: false,
    startedAt: new Date(1000),
    completedAt: new Date(1003),
  };
}

test("Bash request retains timeout policy, signal, progress and cwd ordering", async () => {
  const requests: ExecutionRequest[] = [];
  const events: SessionEvent[] = [];
  const controller = new AbortController();
  const cwd = join(process.cwd(), "child");
  const order: string[] = [];
  const executionPort = {
    run: async (request: ExecutionRequest, options: ExecutionRunOptions) => {
      requests.push(request);
      assert.equal(options.signal, controller.signal);
      await options.onEvent?.({
        type: "progress",
        elapsedMs: 2,
        stdoutBytes: 11,
        stderrBytes: 0,
        timestamp: new Date(),
      });
      return { ...executionResult(), resolvedCwd: cwd };
    },
  } as ExecutionPort;
  const entry = createBashToolEntry({
    bashTimeoutPolicy: { defaultTimeoutMs: 1234, maxTimeoutMs: 5678 },
  });
  const output = (await entry.handler(
    { command: "mock-command", timeout: 0 },
    executionContext({
      executionPort,
      abortSignal: controller.signal,
      emitEvent: async (event) => {
        events.push(event);
      },
      setWorkingDirectory: async (path) => {
        assert.equal(path, cwd);
        order.push("cwd");
      },
    }),
  )) as BashOutput;
  order.push("result");
  assert.equal(requests[0]?.timeoutMs, 1234);
  assert.equal(requests[0]?.captureCwdAfterSuccess, true);
  assert.equal(requests[0]?.sandbox?.enabled, true);
  assert.equal(output.stdout, "test-output");
  assert.equal(events.length, 1);
  assert.deepEqual(order, ["cwd", "result"]);
});

test("Bash explicit background uses its lifecycle port and never retries a rejected request", async () => {
  let foregroundCalls = 0;
  let backgroundCalls = 0;
  const context = executionContext({
    executionPort: {
      run: async () => {
        foregroundCalls++;
        return executionResult();
      },
      runBashWithBackgroundLifecycle: async (_request: unknown, policy: { mode: string }) => {
        backgroundCalls++;
        assert.equal(policy.mode, "explicit");
        return { kind: "backgrounded", task: { taskId: "mock-task", outputPath: "mock-output" } };
      },
    } as unknown as ExecutionPort,
  });
  const entry = createBashToolEntry();
  const output = (await entry.handler(
    { command: "mock-command", run_in_background: true },
    context,
  )) as BashOutput;
  assert.equal(output.backgroundTaskId, "mock-task");
  assert.equal(backgroundCalls, 1);
  assert.equal(foregroundCalls, 0);
  await assert.rejects(
    entry.handler(
      { command: "mock-command", run_in_background: true },
      {
        ...context,
        executionPort: {
          ...context.executionPort,
          runBashWithBackgroundLifecycle: async () => {
            backgroundCalls++;
            throw new Error("fixture background request rejected");
          },
        } as unknown as ExecutionPort,
      },
    ),
    /fixture background request rejected/,
  );
  assert.equal(backgroundCalls, 2);
  assert.equal(foregroundCalls, 0);
});

test("Bash starts a declared service immediately and explains automatic backgrounding", async () => {
  const entry = createBashToolEntry();
  async function run(
    input: { background_kind?: "service"; run_in_background?: boolean },
    expectedMode: "explicit" | "auto_on_timeout",
  ) {
    const executionPort = {
      runBashWithBackgroundLifecycle: async (
        request: ExecutionRequest,
        policy: { mode: string },
      ) => {
        assert.equal(policy.mode, expectedMode);
        if (expectedMode === "explicit") {
          assert.equal(request.captureCwdAfterSuccess, undefined);
          assert.equal(request.outputLimit?.persistOutput, "always");
        }
        return { kind: "backgrounded", task: { taskId: "mock-task", outputPath: "mock-output" } };
      },
    } as unknown as ExecutionPort;
    const result = await entry.handler(
      { command: "mock-command", ...input },
      executionContext({ executionPort }),
    );
    return String(entry.formatModelContent?.(result));
  }

  const declared = await run({ background_kind: "service" }, "explicit");
  assert.match(declared, /mock-task/);
  assert.doesNotMatch(declared, /TaskStop/);

  const automatic = await run({}, "auto_on_timeout");
  assert.match(automatic, /foreground timeout/);
  assert.match(automatic, /keep this turn open/);
  assert.match(automatic, /TaskStop.*background_kind: "service"/);

  await run({ background_kind: "service", run_in_background: false }, "auto_on_timeout");
});

test("Bash search does not create file evidence and cat does not suppress a subsequent Read", async () => {
  const filePath = join(process.cwd(), "sample.txt");
  const content = "first match\nrest of the file";
  const revision = { id: "v1", mtimeMs: 1000 };
  let diskReads = 0;
  const context = executionContext({
    abortSignal: new AbortController().signal,
    readFileState: new Map(),
    fileSystemPort: {
      stat: async () => ({ path: filePath, kind: "file", sizeBytes: content.length, revision }),
      readTextFile: async () => {
        diskReads++;
        return { content, revision, sizeBytes: content.length };
      },
      readTextFileRange: async () => ({
        content,
        totalLines: 2,
        linesReturned: 2,
        bytesRead: content.length,
        sizeBytes: content.length,
        revision,
      }),
    } as unknown as FileSystemPort,
  });
  let delivered: ((text: string) => void) | undefined;
  context.onBashContentDelivery = (callback) => {
    delivered = callback;
  };
  let stdout = "1:first match";
  context.executionPort = {
    run: async () => ({
      ...executionResult(),
      stdout: { text: stdout, bytes: stdout.length, truncated: false },
    }),
  } as ExecutionPort;
  const bash = createBashToolEntry();
  await bash.handler({ command: "grep -n first sample.txt" }, context);
  assert.equal(diskReads, 0);
  assert.equal(context.readFileState?.size, 0);
  await bash.handler({ command: "cat sample.txt" }, context);
  assert.equal(context.readFileState?.size, 0);
  stdout = content;
  await bash.handler({ command: "cat sample.txt" }, context);
  assert.equal(context.readFileState?.size, 0);
  delivered?.("only a persisted output preview");
  assert.equal(context.readFileState?.size, 0);
  await bash.handler({ command: "cat sample.txt" }, context);
  delivered?.(content);
  assert.equal(diskReads, 3);
  assert.equal([...context.readFileState!.values()][0]?.sourceTool, "Bash");
  assert.deepEqual(
    buildPostCompactReadStateReminderEntries({ readFileState: context.readFileState }),
    [],
  );
  const read = () => readToolEntry.handler({ file_path: filePath, offset: 1 }, context);
  assert.match(JSON.stringify(await read()), /rest of the file/u);
  assert.match(JSON.stringify(await read()), /file_unchanged/u);
});

test("a size-only file port rereads an equal-length explicit range", async () => {
  const path = join(process.cwd(), "sample.txt");
  let content = "first";
  let reads = 0;
  const context = executionContext({
    abortSignal: new AbortController().signal,
    readFileState: new Map(),
    fileSystemPort: {
      stat: async () => ({ kind: "file", path, sizeBytes: 5 }),
      readTextFileRange: async () => {
        reads++;
        return { path, content, sizeBytes: 5, bytesRead: 5, linesReturned: 1, totalLines: 1 };
      },
    } as unknown as FileSystemPort,
  });
  const read = () => readToolEntry.handler({ file_path: path, offset: 1, limit: 1 }, context);
  assert.match(JSON.stringify(await read()), /first/u);
  content = "other";
  assert.match(JSON.stringify(await read()), /other/u);
  assert.equal(reads, 2);
});

test("Read preserves context-owned fallback cache and revision invalidation", async () => {
  let reads = 0;
  let mtimeMs = 1000;
  const filePath = join(process.cwd(), "fixture.txt");
  const recorded: unknown[] = [];
  const fileSystemPort = {
    stat: async () => ({
      path: filePath,
      kind: "file",
      sizeBytes: 11,
      revision: { id: `revision-${mtimeMs}`, mtimeMs },
    }),
    readTextFileRange: async () => {
      reads++;
      return {
        path: filePath,
        content: "first\nlast",
        encoding: "utf-8",
        bytesRead: 11,
        sizeBytes: 11,
        truncated: false,
        startLine: 1,
        lineCount: 2,
        totalLines: 2,
        revision: { id: `revision-${mtimeMs}`, mtimeMs },
      };
    },
  } as unknown as FileSystemPort;
  const context = executionContext({
    fileSystemPort,
    recordReadFileStateMetadata: (metadata) => {
      recorded.push(metadata);
    },
  });
  const first = (await readToolEntry.handler({ file_path: filePath }, context)) as ReadOutput;
  assert.equal(readToolEntry.formatModelContent?.(first), "1\tfirst\n2\tlast");
  const second = (await readToolEntry.handler({ file_path: filePath }, context)) as ReadOutput;
  assert.equal(second.type, "file_unchanged");
  assert.equal(reads, 1);
  mtimeMs++;
  assert.equal(
    ((await readToolEntry.handler({ file_path: filePath }, context)) as ReadOutput).type,
    "text",
  );
  assert.equal(reads, 2);
  await readToolEntry.handler({ file_path: filePath }, { ...context });
  assert.equal(reads, 3);
  assert.equal(recorded.length, 4);
});

test("Read invalid inputs preserve preflight failure and media-only output", async () => {
  let stats = 0;
  const context = executionContext({
    fileSystemPort: {
      stat: async () => {
        stats++;
      },
    } as unknown as FileSystemPort,
  });
  await assert.rejects(
    readToolEntry.handler({ file_path: "blocked.exe" }, context),
    /tool_use_error/,
  );
  assert.equal(stats, 0);
  assert.equal(
    readToolEntry.validateInput?.({ file_path: "file.pdf", pages: "0" }, {}).result,
    false,
  );
  const content = readToolEntry.formatModelContent?.({
    type: "image",
    mimeType: "image/png",
    base64: "aGVsbG8=",
    originalSize: 5,
  });
  assert.ok(Array.isArray(content));
  assert.equal(content.length, 1);
  assert.equal(content[0]?.type, "image");
});

test("Bash registers a short cat only after delivery and skips a serialized artifact preview", async () => {
  for (const long of [true, false]) {
    const body = long ? "x".repeat(20000) + "\nMIDDLE_RULE\n" + "y".repeat(20000) : "MIDDLE_RULE";
    const f = recoveryFile(body);
    const registry = createToolRegistry();
    registry.register(createBashToolEntry());
    const state = new Map();
    let saved = "";
    const executor = createToolExecutor({
      registry,
      permissionService: new PermissionService(),
      sessionId: "fixture" as never,
      getMode: () => "yolo",
      getWorkingDirectory: () => f.root,
      getWorkspaceRoot: () => f.root,
      emitEvent: async () => {},
      fileSystemPort: f.port,
      readFileState: state,
      artifactStore: {
        writeToolResultArtifact: async ({ content }: { content: string }) => {
          saved = content;
          return { uri: "artifact:fixture", path: "fixture-output.txt" };
        },
      } as never,
      executionPort: {
        run: async () => ({
          ...executionResult(),
          stdout: { text: body, bytes: body.length, truncated: false },
        }),
      } as ExecutionPort,
    });
    const result = await executor.execute({
      id: "file-cat",
      name: "Bash",
      input: { command: "cat source.ts" },
    });
    assert.equal(result.success, true);
    assert.equal(result.serialization?.truncated, long);
    assert.equal(saved.includes("MIDDLE_RULE"), long);
    assert.equal(String(result.modelContent).includes("MIDDLE_RULE"), !long);
    assert.equal(state.size, long ? 0 : 1);
  }
});
