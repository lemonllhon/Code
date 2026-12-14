import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "../agent-runtime.js";
import { defaultPermissionConfig, PermissionService } from "../../permission/service.js";
import { applyMemoryFilePermission } from "../../tool/executor/memory-file-permission.js";
import { resolveWorkflowActorRuntimePolicy } from "../../subagent/child-runtime-kernel.js";

function createFakeRuntimeModel(
  handler: (callIndex: number, request: ModelTextRequest) => Promise<ModelTextResult>,
): Model {
  let callIndex = 0;
  return {
    providerId: "test",
    modelId: "test-max-turns",
    options: {},
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128_000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    generateText: async (request: ModelTextRequest) => handler(callIndex++, request),
    streamText: async function* (request: ModelTextRequest) {
      const result = await handler(callIndex++, request);
      for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
      if (result.text) yield { type: "text_delta", text: result.text };
      yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
    },
  } as unknown as Model;
}

test("AgentRuntime enforces config.maxTurns with toolChoice=none, single text rescue, and deterministic fallback", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-max-turns-"));
  const events: SessionEvent[] = [];

  const seenToolCounts: number[] = [];
  const seenToolChoices: Array<ModelTextRequest["toolChoice"]> = [];
  const seenWrapUpReminder: boolean[] = [];
  const model = createFakeRuntimeModel(async (callIndex, request) => {
    const tools = request.tools ?? [];
    seenToolCounts.push(tools.length);
    seenToolChoices.push(request.toolChoice);
    seenWrapUpReminder.push(
      JSON.stringify(request.messages).includes("Final turn budget reached (2 steps)"),
    );

    if (callIndex === 0) {
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [
          {
            id: "tc_max_turns_1",
            name: "Glob",
            input: { pattern: "*.nonexistent" },
          },
        ],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      };
    }

    // 即使收口步和单次抢救步都持续幻觉出工具调用，Runtime 也必须在 1 次抢救后拦截并兜底退出。
    return {
      text: "",
      finishReason: "tool-calls",
      toolCalls: [
        {
          id: `tc_max_turns_hallucinated_${callIndex}`,
          name: "Glob",
          input: { pattern: "*" },
        },
      ],
      usage: { inputTokens: 120, outputTokens: 15, totalTokens: 135 },
    };
  });

  const runtime = new AgentRuntime(
    createSessionId("sess_max_turns_1"),
    {
      workingDirectory: directory,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "test-max-turns" },
      modelStreaming: "off",
      streamingToolExecution: "off",
      maxTurns: 2,
      taskType: "subagent_child",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      nativeSearchEnhancementsEnabled: false,
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: () => model,
    },
  );
  t.after(async () => {
    await runtime.closeBrowserSession();
    await rm(directory, { recursive: true, force: true });
  });

  const result = await runtime.executeTurn("请审查当前目录", undefined, { abortSignal: t.signal });
  assert.equal(
    seenToolCounts.length,
    3,
    "step 0 + wrap-up step (toolChoice=none) + at most 1 plain-text rescue step",
  );
  assert.ok(seenToolCounts[0]! > 0, "step 0 exposes tools");
  assert.equal(
    seenToolCounts[1],
    seenToolCounts[0],
    "wrap-up step keeps identical tools schema prefix for KV-Cache",
  );
  assert.equal(seenToolChoices[0], undefined);
  assert.equal(seenToolChoices[1], "none", "wrap-up step enforces toolChoice=none");
  assert.equal(seenToolCounts[2], 0, "single text-only rescue step strips tools");
  assert.equal(seenToolChoices[2], undefined, "rescue step omits toolChoice when tools=[]");
  assert.equal(seenWrapUpReminder[0], false);
  assert.equal(seenWrapUpReminder[1], true);
  assert.match(result.response, /最大轮次预算（2 轮）/u);
});

test("AgentRuntime emits soft warning at maxTurns-2 and rescues findings on empty hallucinated wrap-up", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-max-turns-rescue-"));
  const events: SessionEvent[] = [];

  const seenSoftWarning: boolean[] = [];
  const seenToolCounts: number[] = [];
  const seenToolChoices: Array<ModelTextRequest["toolChoice"]> = [];
  const seenRescueUserPrompt: boolean[] = [];

  const model = createFakeRuntimeModel(async (callIndex, request) => {
    const serialized = JSON.stringify(request.messages);
    seenSoftWarning.push(serialized.includes("1 tool step remaining before final synthesis"));
    seenToolCounts.push((request.tools ?? []).length);
    seenToolChoices.push(request.toolChoice);
    seenRescueUserPrompt.push(
      serialized.includes(
        "Your previous tool call(s) were blocked because the turn budget is exhausted",
      ),
    );

    if (callIndex === 0 || callIndex === 1) {
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [{ id: `tc_step_${callIndex}`, name: "Glob", input: { pattern: "*.ts" } }],
        usage: { inputTokens: 80, outputTokens: 15, totalTokens: 95 },
      };
    }
    if (callIndex === 2) {
      // 收口步模型无视 toolChoice="none" 发出 0 字幻觉工具调用，触发单次纯文本抢救。
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [{ id: "tc_ignored_wrapup", name: "Glob", input: { pattern: "*" } }],
        usage: { inputTokens: 110, outputTokens: 12, totalTokens: 122 },
      };
    }
    return {
      text: "Rescued audit summary with concrete file:line evidence.",
      finishReason: "stop",
      toolCalls: [],
      usage: { inputTokens: 120, outputTokens: 25, totalTokens: 145 },
    };
  });

  const runtime = new AgentRuntime(
    createSessionId("sess_max_turns_rescue"),
    {
      workingDirectory: directory,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "test-max-turns" },
      modelStreaming: "off",
      streamingToolExecution: "off",
      maxTurns: 3,
      taskType: "subagent_child",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      nativeSearchEnhancementsEnabled: false,
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: () => model,
    },
  );
  t.after(async () => {
    await runtime.closeBrowserSession();
    await rm(directory, { recursive: true, force: true });
  });

  const result = await runtime.executeTurn("Audit release diff", undefined, {
    abortSignal: t.signal,
  });
  assert.equal(result.response, "Rescued audit summary with concrete file:line evidence.");
  assert.deepEqual(seenSoftWarning, [false, true, true, true]);
  assert.equal(seenToolCounts[2], seenToolCounts[0]);
  assert.equal(seenToolChoices[2], "none");
  assert.equal(seenToolCounts[3], 0);
  assert.equal(seenToolChoices[3], undefined);
  assert.deepEqual(seenRescueUserPrompt, [false, false, false, true]);
});

test("AgentRuntime preserves model final wrap-up text when maxTurns final step answers cleanly", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-max-turns-clean-"));
  const events: SessionEvent[] = [];

  let calls = 0;
  const model = createFakeRuntimeModel(async (callIndex) => {
    calls += 1;
    if (callIndex === 0) {
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [
          {
            id: "tc_max_turns_clean_1",
            name: "Glob",
            input: { pattern: "*.ts" },
          },
        ],
        usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
      };
    }
    return {
      text: "Final concise audit report.",
      finishReason: "stop",
      toolCalls: [],
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
    };
  });

  const runtime = new AgentRuntime(
    createSessionId("sess_max_turns_2"),
    {
      workingDirectory: directory,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "test-max-turns" },
      modelStreaming: "off",
      streamingToolExecution: "off",
      maxTurns: 2,
      taskType: "subagent_child",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      nativeSearchEnhancementsEnabled: false,
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: () => model,
    },
  );
  t.after(async () => {
    await runtime.closeBrowserSession();
    await rm(directory, { recursive: true, force: true });
  });

  const result = await runtime.executeTurn("Audit the repo", undefined, { abortSignal: t.signal });
  assert.equal(calls, 2);
  assert.equal(result.response, "Final concise audit report.");
});

test("AgentRuntime streaming maxTurns wrap-up blocks streaming tool execution and keeps turn_budget_wrapup out of canonical history", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-max-turns-stream-"));
  const events: SessionEvent[] = [];
  const seenWrapUpPerCall: boolean[] = [];

  const model = createFakeRuntimeModel(async (callIndex, request) => {
    seenWrapUpPerCall.push(
      JSON.stringify(request.messages).includes("Final turn budget reached (2 steps)"),
    );
    if (callIndex === 0) {
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [{ id: "tc_stream_1", name: "Glob", input: { pattern: "*.ts" } }],
        usage: { inputTokens: 40, outputTokens: 10, totalTokens: 50 },
      };
    }
    if (callIndex === 1) {
      // 流式模式下在收口步幻觉出只读 Glob，streamingToolCoordinator 必须拒绝提前执行。
      return {
        text: "Synthesized wrap-up answer.",
        finishReason: "tool-calls",
        toolCalls: [{ id: "tc_stream_hallucinated", name: "Glob", input: { pattern: "*" } }],
        usage: { inputTokens: 60, outputTokens: 15, totalTokens: 75 },
      };
    }
    // 后续新轮次（如 SendMessage 恢复）不得在 canonical history 中残留上一轮的 turn_budget_wrapup。
    return {
      text: "Second turn clean.",
      finishReason: "stop",
      toolCalls: [],
      usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
    };
  });

  const runtime = new AgentRuntime(
    createSessionId("sess_max_turns_stream"),
    {
      workingDirectory: directory,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "test-max-turns" },
      modelStreaming: "on",
      streamingToolExecution: "readOnly",
      maxTurns: 2,
      taskType: "subagent_child",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      nativeSearchEnhancementsEnabled: false,
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: () => model,
    },
  );
  t.after(async () => {
    await runtime.closeBrowserSession();
    await rm(directory, { recursive: true, force: true });
  });

  const first = await runtime.executeTurn("First turn", undefined, { abortSignal: t.signal });
  assert.equal(first.response, "Synthesized wrap-up answer.");
  assert.equal(
    events.some(
      (event) =>
        "payload" in event && JSON.stringify(event.payload).includes("tc_stream_hallucinated"),
    ),
    false,
    "hallucinated streaming tool call must not execute or emit tool events during wrap-up",
  );

  const second = await runtime.executeTurn("Follow-up turn", undefined, { abortSignal: t.signal });
  assert.equal(second.response, "Second turn clean.");
  assert.deepEqual(seenWrapUpPerCall, [false, true, false]);
});

test("strictPlanReadOnly and workflow read-only admission enforce hard read-only barriers", async () => {
  const strictService = new PermissionService({
    ...defaultPermissionConfig,
    strictPlanReadOnly: true,
  });

  // 1. alwaysAsk 的 Bash(keep_alive_after_task) 在只读子代理 plan 模式下必须硬拒绝而非弹窗
  const retainedBashDecision = strictService.checkPermission(
    {
      toolName: "Bash",
      input: { command: "rm -rf tmp", keep_alive_after_task: true },
      mode: "yolo",
      planEnabled: true,
      riskLevel: "high",
    },
    { alwaysAsk: true, readOnly: false, destructive: false, approvalSource: "user" },
  );
  assert.equal(retainedBashDecision.decision, "deny");
  assert.equal(retainedBashDecision.ruleId, "mode.plan.nonReadOnly");

  // 2. project.ask 规则不能把只读子代理的 plan 硬拒绝降级为弹窗
  const projectAskDecision = strictService.checkPermission(
    {
      toolName: "Bash",
      input: { command: "npm test" },
      mode: "build",
      planEnabled: true,
      riskLevel: "high",
    },
    { readOnly: false, destructive: false },
    { version: 1, ask: [{ toolName: "Bash" }] },
  );
  assert.equal(projectAskDecision.decision, "deny");

  // 3. 只读子代理 plan 模式下拒绝未标记 readOnly 的写能力 MCP 工具
  const writableMcpDecision = strictService.checkPermission(
    {
      toolName: "mcp__github__create_issue",
      input: {},
      mode: "build",
      planEnabled: true,
      riskLevel: "medium",
    },
    { readOnly: false, destructive: false, permission: { name: "mcp", riskLevel: "medium" } },
  );
  assert.equal(writableMcpDecision.decision, "deny");

  // 4. applyMemoryFilePermission 不得为子代理放行 mode.plan.nonReadOnly（如 MemoryHistory undo）
  const childMemoryDecision = applyMemoryFilePermission({
    decision: {
      decision: "deny",
      allowed: false,
      escalated: false,
      mode: "build",
      ruleId: "mode.plan.nonReadOnly",
      riskLevel: "medium",
    },
    executionInput: { action: "undo", version: 1 },
    isChildRuntime: true,
    memoryRoot: "/tmp/memory",
    toolName: "MemoryHistory",
    workingDirectory: "/tmp",
    workspaceRoot: "/tmp",
  });
  assert.equal(childMemoryDecision.decision, "deny");

  // 5. 动态工作流只读 actor 的 toolOperationAdmission 拦截写工具与非只读 Bash
  const policy = resolveWorkflowActorRuntimePolicy({
    actorId: "actor_reviewer_1",
    persona: { readOnly: true },
    mandatoryDisallowedTools: [],
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
  });
  assert.equal(policy.effectiveReadOnly, true);
  assert.ok(policy.toolOperationAdmission);
  await assert.rejects(
    () =>
      policy.toolOperationAdmission!.acquire({
        toolName: "Bash",
        toolInput: { command: "echo bad > hack.txt" },
        readOnly: false,
        sideEffectScope: "workspace",
        workingDirectory: process.cwd(),
        workspaceRoot: process.cwd(),
      }),
    /Mutating tool "Bash" is blocked/,
  );
});
