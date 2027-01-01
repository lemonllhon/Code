import assert from "node:assert/strict";
import test from "node:test";
import {
  createProjectId,
  createSessionId,
  SessionEventType,
  type McpPort,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionInfo,
} from "@lcode/contracts";
import { registerMcpTools } from "../../mcp/index.js";
import type { AgentRuntime } from "../agent-runtime.js";
import { checklistStore } from "../todo-interaction.test-support.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

test("zero tools: isolate tool and skill history from current permissions and restore the next turn", async (t) => {
  const prior: SessionInfo = {
    id: createSessionId(),
    projectID: createProjectId(),
    taskType: "interactive",
    slug: "fixture",
    directory: process.cwd(),
    title: "Fixture dashboard widgets",
    version: "1",
    time: { created: 1, updated: 1 },
  };
  const persisted: unknown[] = [];
  const { runtime, model, storedEvents } = createMockRuntime(
    {
      workingDirectory: prior.directory,
      mode: "yolo",
      capabilityExposure: "full",
      toolAllowlist: ["Read", "Agent", "ReadSessionContext"],
      modelStreaming: "off",
      sessionRecall: { enabled: true },
      subagents: {
        enabled: true,
        profiles: [
          {
            name: "fixture-role",
            description: "Fixture",
            systemPrompt: "Fixture",
            source: "project",
          },
        ],
      },
    },
    undefined,
    undefined,
    {
      sessionStore: {
        ...checklistStore([], [], persisted),
        listSessions: async () => [prior],
        getSession: async (id) => (id === prior.id ? prior : null),
      },
    },
  );
  t.after(() =>
    (runtime as typeof runtime & Pick<AgentRuntime, "closeBrowserSession">).closeBrowserSession(),
  );
  const tool = { id: "old-lookup", name: "Skill", input: { skill: "fixture-viewer" } };
  const skill = '<skill_content name="fixture-viewer">Inspect a dashboard.</skill_content>';
  runtime.messageHistory.replaceMessages([
    { role: "user", content: "Inspect the sample dashboard." },
    { role: "assistant", content: "", toolCalls: [tool] },
    { role: "tool", toolCallId: tool.id, toolName: tool.name, content: skill },
    { role: "assistant", content: "The sample has three widgets." },
  ]);
  const requests: ModelTextRequest[] = [];
  model.generateText = async (request) => {
    requests.push(request);
    return { text: "Three widgets.", finishReason: "stop", usage: {} };
  };
  await runtime.executeTurn("Fixture dashboard widgets", undefined, { toolDisallowlist: ["*"] });
  const restricted = requests[0]!;
  assert.deepEqual(restricted.tools ?? [], []);
  assert.ok(
    restricted.messages.some((message) => message.role === "tool" && message.content === skill),
  );
  const reminder = "All tools are disabled in this turn.";
  assert.ok(JSON.stringify(restricted.messages.at(-1)).includes(reminder));
  assert.doesNotMatch(
    JSON.stringify(restricted.messages),
    /Specialist role team|ReadSessionContext with a focused query/,
  );
  assert.match(
    JSON.stringify(restricted.messages),
    /ReadSessionContext is unavailable in this turn/,
  );
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  assert.doesNotMatch(JSON.stringify(entries), /zero_tool_turn|role_team_roster/);
  await runtime.executeTurn("Summarize the sample.", undefined);
  assert.equal(requests.length, 2);
  assert.ok(requests[1]!.tools?.some((tool) => tool.name === "Read"));
  assert.match(JSON.stringify(requests[1]!.messages), /Specialist role team/);
  const recorded = storedEvents.filter((event) => event.type === SessionEventType.ModelRequest);
  assert.ok(
    !JSON.stringify([requests[1]!.messages, recorded, persisted, entries]).includes(reminder),
  );
});

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const streaming of ["off", "on"] as const) {
    test(`${deliveryKind}/${streaming}: ask and look turns execute zero tools including forced write, subagent, and MCP calls`, async (t) => {
      const mcpWrite = "mcp__cua__left_click";
      const { runtime, model } = createMockRuntime({
        clientMode: deliveryKind,
        deliveryKind,
        capabilityExposure: "full",
        mode: "yolo",
        modelStreaming: streaming,
        streamingToolExecution: streaming === "on" ? "readOnly" : "off",
        toolAllowlist: ["Read", "Write", "Bash", "Agent", mcpWrite],
      });
      t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());

      let mcpCalls = 0;
      registerMcpTools(
        runtime.registry,
        {
          callTool: async () => {
            mcpCalls += 1;
            return { content: [{ type: "text", text: "clicked" }] };
          },
        } as unknown as McpPort,
        [
          {
            serverName: "cua",
            toolName: "left_click",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: false },
            approval: "allow",
          },
        ],
      );

      let step = 0;
      const exposedByStep: string[][] = [];
      function respond(request: ModelTextRequest): ModelTextResult {
        step += 1;
        exposedByStep.push(request.tools?.map((tool) => tool.name) ?? []);
        if (step === 1) {
          // 模拟模型在 ask/look 只读轮强行试图调用写工具、子代理与 CUA 点击。
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [
              { id: "call-mcp", name: mcpWrite, input: {} },
              { id: "call-agent", name: "Agent", input: { prompt: "bypass" } },
            ],
          };
        }
        return { text: "只读解释完成", finishReason: "stop", usage: {} };
      }

      model.generateText = async (request) => respond(request);
      model.streamText = async function* (request) {
        const result = respond(request);
        for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
        if (result.text) yield { type: "text_delta", text: result.text };
        yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
      };

      const lookResult = await runtime.executeTurn("解释一下这个按钮", undefined, {
        toolDisallowlist: ["*"],
      });
      assert.equal(lookResult.response, "只读解释完成");
      assert.equal(mcpCalls, 0);
      assert.deepEqual(exposedByStep, [[], []]);
    });
  }
}

test("full mode partial turn toolDisallowlist blocks forced write calls while preserving allowed tools", async (t) => {
  const mcpWrite = "mcp__cua__type";
  const mcpRead = "mcp__cua__describe";
  const { runtime, model } = createMockRuntime({
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
    capabilityExposure: "full",
    mode: "yolo",
    modelStreaming: "off",
    toolAllowlist: [mcpWrite, mcpRead],
  });
  t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());

  const called: string[] = [];
  registerMcpTools(
    runtime.registry,
    {
      callTool: async (call: { toolName: string }) => {
        called.push(call.toolName);
        return { content: [{ type: "text", text: "ok" }] };
      },
    } as unknown as McpPort,
    [
      {
        serverName: "cua",
        toolName: "type",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: false },
        approval: "allow",
      },
      {
        serverName: "cua",
        toolName: "describe",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: true },
        approval: "allow",
      },
    ],
  );

  let step = 0;
  model.generateText = async () => {
    step += 1;
    if (step === 1) {
      return {
        text: "",
        finishReason: "tool-calls",
        usage: {},
        toolCalls: [
          { id: "forced-write", name: mcpWrite, input: {} },
          { id: "allowed-read", name: mcpRead, input: {} },
        ],
      };
    }
    return { text: "done", finishReason: "stop", usage: {} };
  };

  await runtime.executeTurn("observe only", undefined, { toolDisallowlist: [mcpWrite] });
  assert.deepEqual(called, ["describe"]);
});

test("queued act submission during an in-flight read-only turn never widens the running turn", async (t) => {
  const mcpWrite = "mcp__cua__left_click";
  const { runtime, model } = createMockRuntime({
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
    capabilityExposure: "full",
    mode: "yolo",
    modelStreaming: "off",
    toolAllowlist: [mcpWrite],
  });
  t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());

  let mcpCalls = 0;
  registerMcpTools(
    runtime.registry,
    {
      callTool: async () => {
        mcpCalls += 1;
        return { content: [{ type: "text", text: "clicked" }] };
      },
    } as unknown as McpPort,
    [
      {
        serverName: "cua",
        toolName: "left_click",
        inputSchema: { type: "object", properties: {} },
        annotations: { readOnlyHint: false },
        approval: "allow",
      },
    ],
  );

  let releaseFirstStep!: () => void;
  const firstStepEntered = new Promise<void>((resolve) => {
    let step = 0;
    model.generateText = async (request) => {
      step += 1;
      if (step === 1) {
        resolve();
        await new Promise<void>((done) => {
          releaseFirstStep = done;
        });
        assert.deepEqual(request.tools ?? [], []);
        return {
          text: "",
          finishReason: "tool-calls",
          usage: {},
          toolCalls: [{ id: "attempt-elevate", name: mcpWrite, input: {} }],
        };
      }
      return { text: "ask done", finishReason: "stop", usage: {} };
    };
  });

  const runningReadOnly = runtime.admitPrompt("问一问", undefined, {
    delivery: "start_turn",
    queueDelivery: "queue",
    toolDisallowlist: ["*"],
  });
  const receipt1 = await runningReadOnly;
  assert.equal(receipt1.kind, "started");
  await firstStepEntered;

  // 在 ask 轮进行中切换为帮我做并提交：必须排队，绝不提权当前轮。
  const receipt2 = await runtime.admitPrompt("帮我点一下", undefined, {
    delivery: "start_turn",
    queueDelivery: "queue",
  });
  assert.equal(receipt2.kind, "queued");

  releaseFirstStep();
  await receipt1.completion;
  assert.equal(mcpCalls, 0);
});
