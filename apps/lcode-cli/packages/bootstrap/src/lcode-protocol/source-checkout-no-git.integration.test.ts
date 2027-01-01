import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import {
  createInMemorySessionEventStore,
  createSessionId,
  SESSION_ENTRY_SOURCE_CHECKOUT,
  type Model,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "@lcode/core";
import { lcodeProtocolMethods } from "@lcode/shared";
import { createProtocolCheckoutExecutionPort } from "./checkout-execution-port.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

test("a project without git can read, edit, write and continue the conversation", async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "lcode-no-git-"));
  const workspacePath = join(root, "project");
  const sample = join(workspacePath, "sample.txt");
  const output = join(workspacePath, "out.txt");
  const store = createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
  const sessionId = createSessionId();
  let runtime: AgentRuntime | undefined;
  const previous = new Map<string, string | undefined>();
  t.after(async () => {
    runtime?.beginShutdown();
    store.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await mkdir(workspacePath);
  await writeFile(sample, "original\n");
  const bin = join(root, "empty-bin");
  await mkdir(bin);
  for (const key of ["PATH", "GIT_DIR", "GIT_WORK_TREE", "HOME", "USERPROFILE", "LCODE_HOME"]) {
    previous.set(key, process.env[key]);
    if (key.startsWith("GIT_")) delete process.env[key];
    else process.env[key] = key === "PATH" ? bin : root;
  }
  await assert.rejects(promisify(execFile)("git", ["--version"], { cwd: workspacePath }), {
    code: "ENOENT",
  });

  const calls: string[] = [];
  const host = {
    deps: { sessionStore: store },
    requestClient: async (method: string) => {
      calls.push(method);
      return method === lcodeProtocolMethods.checkoutAcquireWriter
        ? { permitId: "test" }
        : { released: true };
    },
  } as unknown as LCodeProtocolAgentServerContext;
  const tools = [
    { name: "Read", input: { file_path: sample } },
    { name: "Edit", input: { file_path: sample, old_string: "original", new_string: "changed" } },
    { name: "Write", input: { file_path: output, content: "done\n" } },
  ];
  let step = 0;
  const selection = { providerId: "fixture", modelId: "fixture" };
  const model = {
    ...selection,
    options: {},
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    async *streamText(): AsyncGenerator<ModelStreamEvent> {
      const tool = tools[step++];
      yield { type: "start" };
      if (tool) {
        yield { type: "tool_call", toolCall: { id: "step-" + step, ...tool } };
      } else {
        yield { type: "text_delta", text: "done" };
      }
      yield { type: "finish", finishReason: tool ? "tool-calls" : "stop", usage: {} };
    },
  } as unknown as Model;
  runtime = new AgentRuntime(
    sessionId,
    {
      workingDirectory: workspacePath,
      workspacePath,
      mode: "yolo",
      modelStreaming: "on",
      modelSelection: selection,
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      toolAllowlist: tools.map((tool) => tool.name),
      nativeSearchEnhancementsEnabled: false,
    },
    {
      modelFactory: () => model,
      sessionStore: store,
      fileSystemPort: createNodeFileSystemAdapter(),
      eventStore: createInMemorySessionEventStore(),
      checkoutExecutionPort: createProtocolCheckoutExecutionPort(host, {
        workspacePath,
        workspaceKey: workspacePath,
      }),
    },
  );
  const admission = await runtime.admitPrompt("Edit sample.txt and write out.txt", undefined, {
    abortSignal: t.signal,
  });
  assert.equal(admission.kind, "started");
  await admission.completion;
  // completion 返回时前台命令可能仍在收尾，续轮通过同一运行时队列串行执行。
  await runtime.executeTurn("What changed?", undefined, { abortSignal: t.signal });

  const messages = await store.messages({ sessionID: sessionId });
  assert.deepEqual(
    messages.flatMap((message) =>
      message.parts
        .filter((part) => part.type === "tool")
        .map((part) => [part.tool, part.state.status]),
    ),
    tools.map((tool) => [tool.name, "completed"]),
  );
  assert.equal(step, tools.length + 2);
  assert.equal(await readFile(sample, "utf8"), "changed\n");
  assert.equal(await readFile(output, "utf8"), "done\n");
  assert.deepEqual((await readdir(workspacePath)).sort(), ["out.txt", "sample.txt"]);
  assert.deepEqual(
    await store.sessionEntries({ sessionID: sessionId, type: SESSION_ENTRY_SOURCE_CHECKOUT }),
    [],
  );
  const pair = [
    lcodeProtocolMethods.checkoutAcquireWriter,
    lcodeProtocolMethods.checkoutReleaseWriter,
  ];
  assert.deepEqual(calls, [...pair, ...pair]);
});
