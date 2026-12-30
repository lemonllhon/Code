import assert from "node:assert/strict";
import test from "node:test";
import type { McpPort, ModelTextRequest, ModelTextResult } from "@lcode/contracts";
import { registerMcpTools } from "../../mcp/index.js";
import type { AgentRuntime } from "../agent-runtime.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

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
