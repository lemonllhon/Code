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
            if (steps === 1) {
              assert.ok(!names.includes(hiddenTool));
              if (!child) assert.ok(!names.includes("CronCreate"));
            } else {
              assert.ok(names.includes(hiddenTool));
              if (!child) assert.equal(names.includes("CronCreate"), !external);
              assert.ok(!names.includes("mcp__fixture__unused"));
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
                ...(external ? [hiddenTool, "mcp__fixture__unused"] : []),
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
              ["inspect", "unused"].map((toolName) => ({
                serverName: "fixture",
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
