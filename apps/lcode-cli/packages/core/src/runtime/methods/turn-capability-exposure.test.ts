import assert from "node:assert/strict";
import test from "node:test";
import { CapabilityExposure } from "../../tool/capability-exposure.js";
import { createToolRegistry } from "../../tool/registry.js";
import { toolSearchToolEntry } from "../../tool/handlers/tool-search.js";
import type { ToolEntry } from "../../tool/types.js";
import { projectTurnCapabilities } from "./turn-capability-exposure.js";
import { persistModelStepToolResults } from "./turn-tool-result-persistence.js";
import { createRuntimeToolResultEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { InMemoryRuntimeTaskRegistry } from "../../runtime-task/registry.js";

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
