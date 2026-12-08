import assert from "node:assert/strict";
import test from "node:test";
import type { MessagePart, Model, ToolCall } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ExecuteToolsOptions } from "../types.js";
import { ToolRegistryImpl } from "../../tool/registry.js";
import { ToolScheduler, type ToolSchedule } from "../../tool/scheduler.js";
import { createToolExecutor } from "../../tool/executor/impl.js";
import type { ToolEntry, ToolExecutionContext } from "../../tool/types.js";
import { createStreamingToolCoordinator } from "./streaming-tool-coordinator.js";
import { persistPendingToolParts } from "./tool-part-persistence.js";
import { scheduleTools } from "./tools.js";
import { bashToolEntry } from "../../tool/handlers/bash.js";
import { createGitToolEntry } from "../../tool/handlers/git.js";
import { webFetchToolEntry } from "../../tool/handlers/webfetch.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

const tick = () => new Promise<void>((done) => setImmediate(done));
function fixture(block = false, pendingPersist?: Promise<void>) {
  const registry = new ToolRegistryImpl(),
    scheduler = new ToolScheduler();
  const started: string[] = [],
    parts: MessagePart[] = [];
  const contexts: ToolExecutionContext[] = [];
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  for (const name of ["Read", "Write"])
    registry.register({
      metadata: {
        name,
        readOnly: name === "Read",
        concurrentSafe: name === "Read",
        destructive: false,
        needsApproval: false,
        sideEffectScope: name === "Read" ? "none" : "workspace",
        riskLevel: "low",
      },
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
      handler: async (_input, context) => {
        started.push(context.toolCallId);
        contexts.push(context);
        if (block) await pending;
        return {};
      },
    } as ToolEntry);
  const executor = createToolExecutor({
    registry,
    maxConcurrency: 2,
    sessionId: "fixture" as never,
    permissionService: { checkPermission: () => ({ allowed: true, decision: "allow" }) } as never,
    emitEvent: async () => {},
    getMode: () => "yolo",
  });
  const runtime = {
    sessionId: "fixture",
    config: { modelStreaming: "on" },
    registry,
    persistPart: async (part: MessagePart) => {
      if (part.type === "tool" && part.state.status === "pending") await pendingPersist;
      parts.push(part);
    },
    appendEvent: async () => {},
    createEvent: (type: string, payload: unknown) => ({ type, payload }),
    scheduleTools: async (calls: ToolCall[]) =>
      scheduler.schedule(
        calls.map((c) => ({
          toolCallId: c.id,
          toolName: c.name,
          dependsOn: [],
          ...registry.getMetadata(c.name),
        })),
      ),
    emitToolScheduledEvents: async () => [],
    executeTools: async (
      calls: ToolCall[],
      schedule: ToolSchedule,
      options?: ExecuteToolsOptions,
    ) => {
      const generator = executor.executeSchedule(calls, schedule, options);
      while (true) {
        const next = await generator.next();
        if (next.done) return { results: next.value, events: [] };
      }
    },
  } as unknown as AgentRuntimeInternal;
  const state = {
    turnAbortSignal: new AbortController().signal,
    turnTraceContext: {},
    events: [],
  } as unknown as RegularTurnLoopState;
  const coordinator = createStreamingToolCoordinator(runtime, state, {
    assistantMessageId: "message" as never,
    model: { providerId: "fixture", modelId: "fixture", options: {} } as Model,
    traceContext: {},
  });
  return { coordinator, started, parts, release, contexts, state };
}

test("during-stream execution carries the trusted automation identity into the handler", async () => {
  const f = fixture();
  f.state.automationId = "automation-self";
  f.state.readBudget = { readCharacters: 42000 };
  const call = { id: "streamed-call", name: "Read", input: {} };
  f.coordinator.accept(call);
  const results = await f.coordinator.drain([call]);
  assert.equal(results.length, 1);
  assert.equal(f.contexts[0]?.automationTurn, true);
  assert.equal(f.contexts[0]?.automationId, "automation-self");
  assert.deepEqual(f.contexts[0]?.readBudget, { readCharacters: 42000 });
});

test("cancel during pending persistence prevents late admission and running records", async () => {
  let release!: () => void;
  const f = fixture(
    false,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  f.coordinator.accept({ id: "cancelled", name: "Read", input: {} });
  const done = f.coordinator.abandon("cancelled");
  release();
  await done;
  assert.deepEqual(f.started, []);
  assert.ok(!f.parts.some((part) => part.type === "tool" && part.state.status === "running"));
});

for (const names of [
  ["Write", "Read"],
  ["Read", "Write", "Read"],
]) {
  test(`streaming preserves the ${names.join(" -> ")} barrier`, async () => {
    const f = fixture();
    const calls = names.map((name, i) => ({ id: `call-${i}`, name, input: {} }));
    calls.forEach((call) => f.coordinator.accept(call));
    await tick();
    assert.deepEqual(f.started, names[0] === "Read" ? ["call-0"] : []);
    const results = await f.coordinator.drain(calls);
    assert.equal(results.length, names[0] === "Read" ? 1 : 0);
  });
}

test("twelve streamed calls share actual executor permits and only admitted tools become running", async () => {
  const f = fixture(true);
  const calls = Array.from({ length: 12 }, (_, i) => ({
    id: `call-${i}`,
    name: "Read",
    input: {},
  }));
  calls.forEach((call) => f.coordinator.accept(call));
  f.coordinator.accept(calls[0]!);
  try {
    await tick();
    assert.equal(f.started.length, 2);
    assert.equal(
      f.parts.filter((p) => p.type === "tool" && p.state.status === "running").length,
      2,
    );
    assert.equal(
      f.parts.filter((p) => p.type === "tool" && p.state.status === "pending").length,
      12,
    );
  } finally {
    f.release();
  }
  const results = await f.coordinator.drain(calls);
  assert.equal(results.length, 12);
  assert.equal(new Set(f.started).size, 12);
  f.coordinator.accept({ id: "late", name: "Read", input: {} });
  await tick();
  assert.equal(f.started.length, 12);
});

test("TodoWrite does not cut off workspace Read streaming while still blocking TodoRead streaming", async () => {
  const registry = new ToolRegistryImpl();
  const scheduler = new ToolScheduler();
  const started: string[] = [];
  for (const entry of [
    {
      name: "Read",
      readOnly: true,
      concurrentSafe: true,
      sideEffectScope: "none" as const,
    },
    {
      name: "TodoRead",
      readOnly: true,
      concurrentSafe: true,
      sideEffectScope: "none" as const,
    },
    {
      name: "TodoWrite",
      readOnly: true,
      concurrentSafe: false,
      sideEffectScope: "session" as const,
    },
  ]) {
    registry.register({
      metadata: {
        name: entry.name,
        readOnly: entry.readOnly,
        concurrentSafe: entry.concurrentSafe,
        destructive: false,
        needsApproval: false,
        sideEffectScope: entry.sideEffectScope,
        riskLevel: "low",
      },
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
      handler: async (_input, context) => {
        started.push(context.toolCallId);
        return {};
      },
    } as ToolEntry);
  }
  const executor = createToolExecutor({
    registry,
    maxConcurrency: 4,
    sessionId: "fixture" as never,
    permissionService: { checkPermission: () => ({ allowed: true, decision: "allow" }) } as never,
    emitEvent: async () => {},
    getMode: () => "yolo",
  });
  const runtime = {
    sessionId: "fixture",
    config: { modelStreaming: "on" },
    registry,
    persistPart: async () => {},
    appendEvent: async () => {},
    createEvent: (type: string, payload: unknown) => ({ type, payload }),
    scheduleTools: async (calls: ToolCall[]) =>
      scheduler.schedule(
        calls.map((c) => ({
          toolCallId: c.id,
          toolName: c.name,
          dependsOn: [],
          ...registry.getMetadata(c.name),
        })),
      ),
    emitToolScheduledEvents: async () => [],
    executeTools: async (
      calls: ToolCall[],
      schedule: ToolSchedule,
      options?: ExecuteToolsOptions,
    ) => {
      const generator = executor.executeSchedule(calls, schedule, options);
      while (true) {
        const next = await generator.next();
        if (next.done) return { results: next.value, events: [] };
      }
    },
  } as unknown as AgentRuntimeInternal;
  const state = {
    turnAbortSignal: new AbortController().signal,
    turnTraceContext: {},
    events: [],
  } as unknown as RegularTurnLoopState;
  const coordinator = createStreamingToolCoordinator(runtime, state, {
    assistantMessageId: "message" as never,
    model: { providerId: "fixture", modelId: "fixture", options: {} } as Model,
    traceContext: {},
  });
  const calls = [
    { id: "todo-write", name: "TodoWrite", input: {} },
    { id: "todo-read", name: "TodoRead", input: {} },
    { id: "read-1", name: "Read", input: {} },
    { id: "read-2", name: "Read", input: {} },
  ];
  calls.forEach((call) => coordinator.accept(call));
  await tick();
  assert.deepEqual(started, ["read-1", "read-2"]);
  const drained = await coordinator.drain(calls);
  assert.deepEqual(
    drained.map((entry) => entry.toolCallId),
    ["read-1", "read-2"],
  );
});

test("scheduleTools honors per-call dynamic read-only Bash/Git and pre-approved WebFetch", async () => {
  const registry = new ToolRegistryImpl();
  registry.register(bashToolEntry);
  registry.register(createGitToolEntry());
  registry.register(webFetchToolEntry);
  const scheduler = new ToolScheduler();

  const makeRuntime = (mode: "yolo" | "build", dialect: "git-bash" | "powershell") =>
    ({
      config: {
        bashShellSelection: {
          dialect,
          executable: dialect === "git-bash" ? "bash" : "powershell.exe",
        },
      },
      workingDirectory: "/workspace",
      workspaceRoot: "/workspace",
      registry,
      toolScheduler: scheduler,
      getMode: () => mode,
      getPlanEnabled: () => false,
      permissionService: {
        checkPermission: (context: { mode: string }) =>
          context.mode === "yolo"
            ? { allowed: true, decision: "allow" }
            : { allowed: false, decision: "ask" },
      },
    }) as unknown as AgentRuntimeInternal;

  const posixCalls: ToolCall[] = [
    { id: "bash-ro" as never, name: "Bash", input: { command: "ls -la" } },
    {
      id: "git-inspect" as never,
      name: "Git",
      input: { action: "inspect", url: "https://example.invalid/repo.git" },
    },
    { id: "fetch-1" as never, name: "WebFetch", input: { url: "https://example.invalid/a" } },
    { id: "fetch-2" as never, name: "WebFetch", input: { url: "https://example.invalid/b" } },
    { id: "bash-mut" as never, name: "Bash", input: { command: "npm test" } },
  ];
  const yoloSchedule = await scheduleTools.call(makeRuntime("yolo", "git-bash"), posixCalls);
  assert.deepEqual(yoloSchedule.parallelGroups, [
    ["bash-ro", "git-inspect", "fetch-1", "fetch-2"],
    ["bash-mut"],
  ]);

  // build 模式下 WebFetch 仍需审批，必须保持串行屏障；PowerShell 下 Bash 无法安全分析，同样保持串行。
  const buildPsSchedule = await scheduleTools.call(makeRuntime("build", "powershell"), posixCalls);
  assert.deepEqual(buildPsSchedule.parallelGroups, [
    ["bash-ro"],
    ["git-inspect"],
    ["fetch-1"],
    ["fetch-2"],
    ["bash-mut"],
  ]);
});

test("persistPendingToolParts batches multiple pending tool parts through saveParts once", async () => {
  const batches: unknown[] = [];
  let singleCalls = 0;
  const runtime = {
    sessionId: "sess-1",
    sessionStore: {
      saveParts: async (batch: unknown) => {
        batches.push(batch);
      },
    },
    persistPart: async () => {
      singleCalls += 1;
    },
  } as unknown as AgentRuntimeInternal;
  const model = { providerId: "fixture", modelId: "fixture", options: {} } as Model;
  await persistPendingToolParts(runtime, {
    assistantMessageId: "asst-1" as never,
    traceContext: {},
    items: [
      {
        assistantMessageId: "asst-1" as never,
        declarationIndex: 0,
        input: { file_path: "a.ts" },
        model,
        partID: "part-1" as never,
        toolCall: { id: "call-1" as never, name: "Read", input: { file_path: "a.ts" } },
        traceContext: {},
      },
      {
        assistantMessageId: "asst-1" as never,
        declarationIndex: 1,
        input: { file_path: "b.ts" },
        model,
        partID: "part-2" as never,
        toolCall: { id: "call-2" as never, name: "Read", input: { file_path: "b.ts" } },
        traceContext: {},
      },
    ],
  });
  assert.equal(batches.length, 1);
  assert.equal(singleCalls, 0);
});
