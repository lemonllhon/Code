import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  type FileSystemPort,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "../runtime/agent-runtime.js";
import type { AgentRuntimeInternal } from "../runtime/internal.js";
import { agentToolEntry } from "../tool/handlers/agent.js";
import { formatLocalAgentTaskNotification } from "./completion-notification.js";
import {
  extractSubagentObservedFiles,
  formatObservedFilesForModel,
  SubagentEvidenceIndex,
} from "./evidence-summary.js";

test("extractSubagentObservedFiles deduplicates paths, prioritizes modified files, and formats compact XML", () => {
  const map = new Map([
    [
      "/repo/src/a.ts#1:80",
      {
        path: "/repo/src/a.ts",
        content: "const a = 1;",
        mtimeMs: 1,
        readAt: new Date(100),
        offset: 1,
        limit: 80,
        revisionId: "rev-aaaa111122223333",
        sourceTool: "Read" as const,
      },
    ],
    [
      "/repo/src/b.ts#full",
      {
        path: "/repo/src/b.ts",
        content: "const b = 2;",
        mtimeMs: 2,
        readAt: new Date(50),
        revisionId: "rev-bbbb",
        sourceTool: "Edit" as const,
      },
    ],
  ]);

  const files = extractSubagentObservedFiles(map, { workspaceRoot: "/repo" });
  assert.equal(files.length, 2);
  assert.equal(files[0]!.file_path, "/repo/src/b.ts");
  assert.equal(files[0]!.modified, true);
  assert.equal(files[1]!.file_path, "/repo/src/a.ts");
  assert.equal(files[1]!.offset, 1);
  assert.equal(files[1]!.limit, 80);

  const formatted = formatObservedFilesForModel(files);
  assert.ok(formatted);
  assert.match(formatted, /<subagent_observed_files>/u);
  assert.match(formatted, /\/repo\/src\/b\.ts \[modified\] \(rev:rev-bbbb\)/u);
  assert.match(formatted, /\/repo\/src\/a\.ts \(lines 1-80, rev:rev-aaaa1111\)/u);

  const syncModelText = agentToolEntry.formatModelContent?.({
    status: "completed",
    agentId: "agent-1",
    agentType: "Explore",
    description: "Trace auth",
    prompt: "Trace auth",
    content: [{ type: "text", text: "Found owner." }],
    totalToolUseCount: 1,
    totalDurationMs: 10,
    observedFiles: files,
  });
  assert.match(String(syncModelText), /<subagent_observed_files>/u);

  const notification = formatLocalAgentTaskNotification({
    agentId: "agent-1",
    agentType: "Explore",
    description: "Trace auth",
    outputFile: "out.txt",
    parentToolCallId: "call-1",
    result: "Found owner.",
    status: "completed",
    observedFiles: files,
  });
  assert.match(notification, /<subagent_observed_files>/u);
});

test("SubagentEvidenceIndex bounds size and isolates records by workspaceIdentity", () => {
  const index = new SubagentEvidenceIndex(2);
  index.record("a1", "/ws-a", [{ file_path: "/ws-a/1.ts" }, { file_path: "/ws-a/2.ts" }]);
  index.record("a2", "/ws-b", [{ file_path: "/ws-b/3.ts" }]);
  assert.equal(index.size, 2);
  assert.deepEqual(
    index.list("/ws-a").map((item) => item.file_path),
    ["/ws-a/2.ts"],
  );
  assert.deepEqual(
    index.list("/ws-b").map((item) => item.file_path),
    ["/ws-b/3.ts"],
  );
});

test("child Read flows into parent subagentEvidenceIndex and observedFiles without polluting parent readFileState", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-evidence-backflow-"));
  const targetFile = join(root, "sample.ts");
  await writeFile(targetFile, "export const value = 42;\n", "utf8");

  let step = 0;
  const childModel = {
    providerId: "fixture",
    modelId: "fixture",
    options: {},
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    generateText: async (_req: ModelTextRequest): Promise<ModelTextResult> => {
      step += 1;
      if (step === 1) {
        return {
          text: "",
          usage: {},
          finishReason: "tool-calls",
          toolCalls: [{ id: "read-1", name: "Read", input: { file_path: targetFile } }],
        };
      }
      return { text: "value is 42", usage: {}, finishReason: "stop" };
    },
  } as unknown as Model;

  const fsPort = {
    stat: async () => ({
      path: targetFile,
      kind: "file" as const,
      sizeBytes: 25,
      mtimeMs: 1000,
      revision: { id: "rev-sample-1", mtimeMs: 1000, sizeBytes: 25 },
    }),
    readTextFileRange: async () => ({
      path: targetFile,
      content: "export const value = 42;\n",
      lineCount: 1,
      startLine: 1,
      totalLines: 1,
      sizeBytes: 25,
      bytesRead: 25,
      truncated: false,
      encoding: "utf8" as const,
      lineEndings: "LF" as const,
      revision: { id: "rev-sample-1", mtimeMs: 1000, sizeBytes: 25 },
    }),
    readTextFile: async () => ({
      path: targetFile,
      content: "export const value = 42;\n",
      encoding: "utf8" as const,
      lineEndings: "LF" as const,
      sizeBytes: 25,
      revision: { id: "rev-sample-1", mtimeMs: 1000, sizeBytes: 25 },
    }),
  } as unknown as FileSystemPort;

  const events: SessionEvent[] = [];
  const parent = new AgentRuntime(
    createSessionId(),
    {
      workingDirectory: root,
      mode: "build",
      modelSelection: { providerId: "fixture", modelId: "fixture" },
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: true, outputRootDir: join(root, "agents") },
      titleGeneration: { enabled: false },
      modelStreaming: "off",
      streamingToolExecution: "off",
      nativeSearchEnhancementsEnabled: false,
    },
    {
      modelFactory: () => childModel,
      fileSystemPort: fsPort,
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
    },
  );
  const internal = parent as unknown as AgentRuntimeInternal;

  try {
    const result = await internal.subagentPort!.run({
      sessionId: internal.sessionId,
      parentToolCallId: "parent-call-1",
      agentType: "Explore",
      description: "Read sample",
      prompt: "Read sample.ts and report value",
      workingDirectory: root,
      workspaceRoot: root,
      trace: internal.rootTraceContext,
    });
    assert.equal(result.status, "completed");
    assert.ok(result.observedFiles && result.observedFiles.length === 1);
    assert.equal(result.observedFiles[0]!.revisionId, "rev-sample-1");
    assert.equal(internal.subagentEvidenceIndex.size, 1);
    // 安全边界：子代理读取绝不写入父 readFileState，不能绕过父会话编辑新鲜度检查。
    assert.equal(internal.readFileState.size, 0);
  } finally {
    await parent.closeBrowserSession();
    await rm(root, { recursive: true, force: true });
  }
});
