import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  SessionEventType,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type McpPort,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";
import type { AgentRuntimeInternal } from "./internal.js";
import { registerMcpTools } from "../mcp/index.js";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const streaming of ["off", "on"] as const) {
    for (const target of ["builtin", "mcp", "child-mcp", "workflow-mcp"] as const) {
      const external = target !== "builtin";
      const child = target === "child-mcp" || target === "workflow-mcp";
      test(
        `${deliveryKind}/${streaming}/${target}: discover, reject same-response call, execute next request, retain recent successful context`,
        { timeout: 20000 },
        async (t) => {
          const root = await mkdtemp(join(tmpdir(), "lcode-capability-"));
          let steps = 0;
          let lists = 0;
          const hiddenTool = external ? "mcp__fixture__inspect" : "CronList";
          const events: SessionEvent[] = [];
          const next = (request: ModelTextRequest): ModelTextResult => {
            steps++;
            assert.ok(steps <= 4);
            const names = request.tools!.map((tool) => tool.name);
            assert.ok(names.includes("Glob"));
            assert.ok(names.includes("Grep"));
            assert.ok(names.includes("ToolSearch"));
            // 搜索和同批被拒的调用不能展开同服工具。成功调用后才会预选小型服务，
            // 稳定后续请求的工具目录，同时仍需隔离其他服务。
            assert.equal(names.includes("mcp__fixture__unused"), external && steps >= 3);
            assert.ok(!names.includes("mcp__unrelated__other"));
            if (steps === 1) {
              assert.ok(!names.includes(hiddenTool));
              if (!child) assert.ok(!names.includes("CronCreate"));
            } else {
              assert.ok(names.includes(hiddenTool));
              if (!child) assert.equal(names.includes("CronCreate"), !external);
            }
            if (steps === 1)
              return {
                text: "",
                usage: {},
                finishReason: "tool-calls",
                toolCalls: [
                  { id: "hidden-same-response", name: hiddenTool, input: {} },
                  {
                    id: "discover",
                    name: "ToolSearch",
                    input: {
                      query: external ? hiddenTool : "automation",
                      limit: external ? 10 : 1,
                    },
                  },
                ],
              };
            if (steps === 2) {
              assert.equal(lists, 0);
              assert.match(JSON.stringify(request.messages), /not exposed in this request/u);
              return {
                text: "",
                usage: {},
                finishReason: "tool-calls",
                toolCalls: [{ id: "visible-next-request", name: hiddenTool, input: {} }],
              };
            }
            assert.equal(lists, 1);
            return { text: "done", usage: {}, finishReason: "stop" };
          };
          const model = {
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
            generateText: async (request: ModelTextRequest) => next(request),
            streamText: async function* (request: ModelTextRequest) {
              const result = next(request);
              for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
              if (result.text) yield { type: "text_delta", text: result.text };
              yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
            },
          } as unknown as Model;
          const runtime = new AgentRuntime(
            createSessionId(),
            {
              workingDirectory: root,
              clientMode: deliveryKind,
              deliveryKind,
              capabilityExposure: "grouped",
              taskType:
                target === "workflow-mcp"
                  ? "workflow_child"
                  : child
                    ? "subagent_child"
                    : "interactive",
              systemPrompt: child ? "Child fixture prompt" : undefined,
              mode: "build",
              modelSelection: { providerId: "fixture", modelId: "fixture" },
              compact: { enabled: false },
              memory: { enabled: false },
              mcp: { enabled: false },
              subagents: { enabled: false },
              titleGeneration: { enabled: false },
              modelStreaming: streaming,
              streamingToolExecution: streaming === "on" ? "readOnly" : "off",
              toolAllowlist: [
                "ToolSearch",
                "Glob",
                "Grep",
                "CronCreate",
                "CronUpdate",
                "CronDelete",
                "CronList",
                ...(external ? [hiddenTool, "mcp__fixture__unused", "mcp__unrelated__other"] : []),
              ],
              nativeSearchEnhancementsEnabled: false,
            },
            {
              modelFactory: () => model,
              automationPort: {
                create: async () => {
                  throw Error("must not create");
                },
                update: async () => {
                  throw Error("must not update");
                },
                delete: async () => {
                  throw Error("must not delete");
                },
                list: async () => {
                  lists++;
                  return [];
                },
              },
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
          if (external)
            registerMcpTools(
              (runtime as unknown as AgentRuntimeInternal).registry,
              {
                callTool: async () => {
                  lists++;
                  return { content: [{ type: "text", text: "fixture result" }] };
                },
              } as unknown as McpPort,
              ["inspect", "unused", "other"].map((toolName) => ({
                serverName: toolName === "other" ? "unrelated" : "fixture",
                toolName,
                inputSchema: { type: "object", properties: {} },
                annotations: { readOnlyHint: true },
                approval: "allow" as const,
              })),
            );
          (
            runtime as unknown as { ensureContextInitialized(): Promise<void> }
          ).ensureContextInitialized = async () => {};
          try {
            await runtime.executeTurn("inspect what is available", undefined, {
              abortSignal: t.signal,
            });
            assert.equal(steps, 3);
            assert.equal(lists, 1);
            await runtime.executeTurn("read the next file", undefined, { abortSignal: t.signal });
            assert.equal(steps, 4);
            assert.equal(
              events.filter((event) => event.type === SessionEventType.TurnComplete).length,
              2,
            );
            assert.ok(events.some((event) => event.type === SessionEventType.ToolCallError));
          } finally {
            await runtime.closeBrowserSession();
            await rm(root, { recursive: true, force: true });
          }
        },
      );
    }
  }
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    `${deliveryKind}: idle grouped turn exposes Agent directly and auto-activates SendMessage/TaskOutput/TaskStop after synchronous Agent`,
    { timeout: 20000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "lcode-capability-agent-"));
      let steps = 0;
      let launched = 0;
      let sent = 0;
      const events: SessionEvent[] = [];
      const next = (request: ModelTextRequest): ModelTextResult => {
        steps++;
        assert.ok(steps <= 3);
        const names = request.tools!.map((tool) => tool.name);
        assert.ok(names.includes("Agent"), "Agent must be exposed on every grouped step");
        assert.ok(names.includes("ToolSearch"));
        if (steps === 1) {
          assert.ok(!names.includes("SendMessage"));
          assert.ok(!names.includes("TaskOutput"));
          assert.ok(!names.includes("TaskStop"));
          return {
            text: "",
            usage: {},
            finishReason: "tool-calls",
            toolCalls: [
              {
                id: "spawn-explore",
                name: "Agent",
                input: {
                  description: "Inspect auth flow",
                  prompt: "Trace the auth refresh path across modules",
                  subagent_type: "Explore",
                },
              },
            ],
          };
        }
        assert.ok(names.includes("SendMessage"), "SendMessage must auto-expose after Agent");
        assert.ok(names.includes("TaskOutput"), "TaskOutput must auto-expose after Agent");
        assert.ok(names.includes("TaskStop"), "TaskStop must auto-expose after Agent");
        if (steps === 2) {
          return {
            text: "",
            usage: {},
            finishReason: "tool-calls",
            toolCalls: [
              {
                id: "follow-up",
                name: "SendMessage",
                input: {
                  to: "subagent-1",
                  summary: "Check token expiry fallback",
                  message: "Check token expiry fallback as well",
                },
              },
            ],
          };
        }
        return { text: "done", usage: {}, finishReason: "stop" };
      };
      const model = {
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
        generateText: async (request: ModelTextRequest) => next(request),
      } as unknown as Model;
      const runtime = new AgentRuntime(
        createSessionId(),
        {
          workingDirectory: root,
          clientMode: deliveryKind,
          deliveryKind,
          capabilityExposure: "grouped",
          taskType: "interactive",
          mode: "build",
          modelSelection: { providerId: "fixture", modelId: "fixture" },
          compact: { enabled: false },
          memory: { enabled: false },
          mcp: { enabled: false },
          subagents: { enabled: true },
          titleGeneration: { enabled: false },
          modelStreaming: "off",
          streamingToolExecution: "off",
          toolAllowlist: ["ToolSearch", "Read", "Agent", "SendMessage", "TaskOutput", "TaskStop"],
          nativeSearchEnhancementsEnabled: false,
        },
        {
          modelFactory: () => model,
          subagentPort: {
            launch: async (req) => {
              launched++;
              return {
                status: "completed" as const,
                agentId: "subagent-1",
                agentType: req.agentType,
                description: req.description,
                prompt: req.prompt,
                content: [{ type: "text" as const, text: "Found auth refresh owner." }],
                totalToolUseCount: 2,
                totalDurationMs: 12,
              };
            },
            sendMessage: async () => {
              sent++;
              return {
                status: "success" as const,
                messageId: "msg-1",
                agentId: "subagent-1",
                delivery: "resumed_background" as const,
                message: "Verified fallback path.",
              };
            },
          } as never,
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
      (
        runtime as unknown as { ensureContextInitialized(): Promise<void> }
      ).ensureContextInitialized = async () => {};
      try {
        await runtime.executeTurn("帮我排查登录刷新链路为什么偶尔失败", undefined, {
          abortSignal: t.signal,
        });
        assert.equal(steps, 3);
        assert.equal(launched, 1);
        assert.equal(sent, 1);
      } finally {
        await runtime.closeBrowserSession();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}
