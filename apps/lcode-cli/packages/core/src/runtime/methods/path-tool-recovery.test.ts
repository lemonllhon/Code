import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import type { ExecutionPort, FileSystemPort, LogContext, Logger } from "@lcode/contracts";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

test("directory failure, Glob and file Read use the same tool loop without a Shell call", async () => {
  const root = resolve("fixture project");
  const dir = join(root, "member folder");
  const file = join(dir, "sample.md");
  const calls: string[] = [];
  const fileSystemPort: Partial<FileSystemPort> = {
    stat: async ({ path }) => {
      calls.push(`stat:${path}`);
      return { path, kind: path === dir ? "directory" : "file", sizeBytes: 13 };
    },
    searchFiles: async ({ path, pattern }) => {
      calls.push(`glob:${path}`);
      assert.equal(path, dir);
      assert.equal(pattern, "sample.md");
      return { files: [file], durationMs: 1, truncated: false };
    },
    readTextFileRange: async ({ path }) => {
      calls.push(`read:${path}`);
      assert.equal(path, file);
      return {
        path,
        content: "Fixture text.",
        encoding: "utf8",
        truncated: false,
        startLine: 1,
        lineCount: 1,
        totalLines: 1,
        bytesRead: 13,
        sizeBytes: 13,
      };
    },
  };
  const { runtime, model } = createMockRuntime(
    {
      mode: "yolo",
      workingDirectory: root,
      toolAllowlist: ["Read", "Glob"],
    },
    undefined,
    undefined,
    { fileSystemPort: fileSystemPort as FileSystemPort },
  );
  let requests = 0;
  model.streamText = async function* ({ messages }) {
    const results = messages.filter((message) => message.role === "tool");
    const last = results.at(-1);
    switch (++requests) {
      case 1:
        yield {
          type: "tool_call",
          toolCall: { id: "read-directory", name: "Read", input: { file_path: dir } },
        };
        break;
      case 2:
        assert.equal(last?.toolCallId, "read-directory");
        assert.equal(last?.isError, true);
        assert.match(String(last?.content), /Use Glob/);
        yield {
          type: "tool_call",
          toolCall: { id: "find-file", name: "Glob", input: { path: dir, pattern: "sample.md" } },
        };
        break;
      case 3:
        assert.equal(last?.toolCallId, "find-file");
        assert.match(String(last?.content), /sample\.md/);
        yield {
          type: "tool_call",
          toolCall: { id: "read-file", name: "Read", input: { file_path: file } },
        };
        break;
      case 4:
        assert.equal(last?.toolCallId, "read-file");
        assert.match(String(last?.content), /Fixture text\./);
        yield { type: "text_delta", text: "Read the requested file." };
        yield { type: "finish", finishReason: "stop", usage: {} };
        return;
      default:
        assert.fail("Unexpected model retry");
    }
    yield { type: "finish", finishReason: "tool-calls", usage: {} };
  };
  const result = await executeTurnCommand.call(runtime, "Find and read the sample file");
  assert.equal(result.response, "Read the requested file.");
  assert.deepEqual(calls, [`stat:${dir}`, `glob:${dir}`, `stat:${file}`, `read:${file}`]);
});

test("a nonzero Shell exit remains an error for the model and is visible in lifecycle logs", async () => {
  const observations: LogContext[] = [];
  const logger: Logger = {
    info: (_message, context) => {
      if (context?.event === "tool.call.completed") observations.push(context);
    },
    debug() {},
    warn() {},
    error() {},
    child: () => logger,
  };
  const executionPort = {
    run: async () => ({
      status: "failed",
      exitCode: 1,
      durationMs: 3,
      timedOut: false,
      cancelled: false,
      stdout: { text: "", bytes: 0, truncated: false },
      stderr: { text: "Fixture invalid switch", bytes: 22, truncated: false },
      startedAt: new Date(1),
      completedAt: new Date(4),
    }),
  } as ExecutionPort;
  const { runtime, model } = createMockRuntime(
    { mode: "yolo", workingDirectory: resolve("fixture project"), toolAllowlist: ["Bash"] },
    undefined,
    undefined,
    { logger, executionPort },
  );
  let requests = 0;
  model.streamText = async function* ({ messages }) {
    if (++requests === 1) {
      yield {
        type: "tool_call",
        toolCall: { id: "shell", name: "Bash", input: { command: "fixture-invalid-option" } },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    const failure = messages.find(
      (message) => message.role === "tool" && message.toolCallId === "shell",
    );
    assert.equal(failure?.isError, true);
    assert.match(String(failure?.content), /Exit code 1.*Fixture invalid switch/s);
    yield { type: "text_delta", text: "Received the command failure." };
    yield { type: "finish", finishReason: "stop", usage: {} };
  };
  const result = await executeTurnCommand.call(runtime, "Run one fixture command");
  assert.equal(result.response, "Received the command failure.");
  const log = observations.find((entry) => entry.toolCallId === "shell");
  assert.equal(log?.status, "completed");
  assert.equal(log?.commandStatus, "failed");
  assert.equal(log?.exitCode, 1);
  assert.equal(log?.commandResultIsError, true);
  assert.doesNotMatch(JSON.stringify(log), /fixture-invalid-option|Fixture invalid switch/u);
});
