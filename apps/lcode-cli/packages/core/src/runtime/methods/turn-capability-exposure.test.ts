import assert from "node:assert/strict";
import test from "node:test";
import type { McpPort, ModelTextRequest, ModelTextResult } from "@lcode/contracts";
import { registerMcpTools } from "../../mcp/index.js";
import { CapabilityExposure } from "../../tool/capability-exposure.js";
import { createToolRegistry } from "../../tool/registry.js";
import { toolSearchToolEntry } from "../../tool/handlers/tool-search.js";
import type { ToolEntry } from "../../tool/types.js";
import { projectTurnCapabilities } from "./turn-capability-exposure.js";
import { persistModelStepToolResults } from "./turn-tool-result-persistence.js";
import { createRuntimeToolResultEntry } from "../../agent/message-history.js";
import type { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { InMemoryRuntimeTaskRegistry } from "../../runtime-task/registry.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const streaming of ["off", "on"] as const) {
    test(`${deliveryKind}/${streaming}: full mode blocks forced MCP calls only in the coordination turn`, async (t) => {
      const name = "mcp__fixture__inspect";
      const { runtime, model } = createMockRuntime({
        clientMode: deliveryKind,
        deliveryKind,
        capabilityExposure: "full",
        mode: "yolo",
        modelStreaming: streaming,
        streamingToolExecution: streaming === "on" ? "readOnly" : "off",
        toolAllowlist: ["BashBatch", "Read", name],
      });
      t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());
      let calls = 0;
      registerMcpTools(
        runtime.registry,
        {
          callTool: async () => {
            calls++;
            return { content: [{ type: "text", text: "inspected" }] };
          },
        } as unknown as McpPort,
        [
          {
            serverName: "fixture",
            toolName: "inspect",
            inputSchema: { type: "object", properties: {} },
            annotations: { readOnlyHint: true },
            approval: "allow",
          },
        ],
      );
      const exposures: string[][] = [];
      function next(request: ModelTextRequest): ModelTextResult {
        const step = exposures.push(request.tools?.map((tool) => tool.name) ?? []);
        if (step === 1 || step === 3) {
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [{ id: `inspect-${step}`, name, input: {} }],
          };
        }
        return { text: "Done", finishReason: "stop", usage: {} };
      }
      model.generateText = async (request) => next(request);
      model.streamText = async function* (request) {
        const result = next(request);
        for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
        if (result.text) yield { type: "text_delta", text: result.text };
        yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
      };

      await runtime.executeTurn("coordinate", undefined, { toolDisallowlist: ["*", "BashBatch"] });
      assert.equal(calls, 0);
      assert.deepEqual(exposures.slice(), [[], []]);
      await runtime.executeTurn("inspect");
      assert.equal(calls, 1);
      assert.ok(exposures[2]?.includes(name));
      assert.ok(exposures[2]?.includes("BashBatch"));
    });
  }
}

function fixture() {
  const registry = createToolRegistry();
  registry.register(toolSearchToolEntry);
  registry.register({
    ...toolSearchToolEntry,
    metadata: { ...toolSearchToolEntry.metadata, name: "CronList" },
  } as ToolEntry);
  const runtime = {
    registry,
    config: { capabilityExposure: "grouped", taskType: "interactive" },
    getPlanEnabled: () => false,
    runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
  } as unknown as AgentRuntimeInternal;
  const state = {
    input: "inspect",
    turnTraceContext: {},
    turnAbortSignal: new AbortController().signal,
    turnRequestState: {
      entries: [
        { message: { role: "user", content: "inspect" }, metadata: { source: "real_user" } },
      ],
    },
  } as unknown as RegularTurnLoopState;
  return { registry, runtime, state };
}

test("structured hints restore only after current real user and survive no new user", () => {
  const f = fixture();
  const hint = new CapabilityExposure(f.registry)
    .project(f.registry.toContracts(), "inspect", "grouped")
    .discovery!.search({ query: "automation" }).hint;
  f.state.turnRequestState.entries = [
    ...f.state.turnRequestState.entries,
    createRuntimeToolResultEntry("discover", "ToolSearch", "display", false, {
      capabilityDiscovery: hint,
    }),
  ];
  assert.ok(
    projectTurnCapabilities(f.runtime, f.state, f.registry.toContracts()).some(
      (tool) => tool.name === "CronList",
    ),
  );
  const fresh = fixture();
  fresh.state.turnRequestState.entries = [
    ...f.state.turnRequestState.entries,
    { message: { role: "user", content: "next" }, metadata: { source: "real_user" } },
  ];
  assert.ok(
    !projectTurnCapabilities(fresh.runtime, fresh.state, fresh.registry.toContracts()).some(
      (tool) => tool.name === "CronList",
    ),
  );
});

test("guide preselection expands monotonically; automation, model-only and custom prompts preserve original tools", () => {
  const f = fixture();
  projectTurnCapabilities(f.runtime, f.state, f.registry.toContracts());
  f.state.turnRequestState.entries = [
    ...f.state.turnRequestState.entries,
    { message: { role: "user", content: "每周提醒我" }, metadata: { source: "real_user" } },
  ];
  assert.ok(
    projectTurnCapabilities(f.runtime, f.state, f.registry.toContracts()).some(
      (tool) => tool.name === "CronList",
    ),
  );
  for (const kind of ["automation", "model-only", "custom"]) {
    const setup = fixture();
    if (kind === "automation") setup.state.automationId = "automation";
    if (kind === "model-only") setup.state.capabilityExposureExcluded = true;
    if (kind === "custom") setup.runtime.config.systemPrompt = "custom";
    assert.deepEqual(
      projectTurnCapabilities(setup.runtime, setup.state, setup.registry.toContracts()).map(
        (tool) => tool.name,
      ),
      ["CronList"],
    );
  }
});

test("persistence failure cannot commit discovery state", async () => {
  const f = fixture();
  projectTurnCapabilities(f.runtime, f.state, f.registry.toContracts());
  const found = f.state.capabilityRequest!.discovery!.search({ query: "automation" });
  f.runtime.persistPart = async () => {
    throw new Error("fixture persistence failure");
  };
  const result = {
    toolCallId: "discover",
    toolName: "ToolSearch",
    success: true,
    output: found.output,
    capabilityDiscovery: found.hint,
    durationMs: 1,
    startedAt: new Date(),
    completedAt: new Date(),
  };
  await assert.rejects(
    persistModelStepToolResults.call(
      f.runtime,
      f.state,
      { assistantMessageId: "assistant", modelTraceContext: {} } as never,
      {
        results: [result],
        toolParts: new Map([
          ["discover", { partID: "part", input: {}, declarationIndex: 0, startedAt: 0 }],
        ]) as never,
        toolCallById: new Map(),
        streamedResultsById: new Map(),
      },
    ),
    /fixture persistence failure/u,
  );
  assert.equal(
    f.state
      .capabilityExposure!.project(f.registry.toContracts(), "inspect", "grouped")
      .admit("CronList"),
    "not_exposed",
  );
});
