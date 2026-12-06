import assert from "node:assert/strict";
import test from "node:test";
import { InMemoryRuntimeTaskRegistry } from "../../runtime-task/registry.js";
import { createToolRegistry } from "../../tool/registry.js";
import { toolSearchToolEntry } from "../../tool/handlers/tool-search.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { projectTurnCapabilities } from "./turn-capability-exposure.js";

function fixture() {
  const registry = createToolRegistry();
  registry.register(toolSearchToolEntry);
  for (const name of [
    "Read",
    "Agent",
    "TaskOutput",
    "TaskStop",
    "SendMessage",
    "EnterPlanMode",
    "ExitPlanMode",
    "GetWorkflowRun",
    "ResolveWorkflowQuestion",
    "ResumeWorkflowRun",
    "WebFetch",
    "VideoInspect",
    "mcp__node_repl__js",
  ])
    registry.register({
      ...toolSearchToolEntry,
      metadata: { ...toolSearchToolEntry.metadata, name },
    });
  const runtime = {
    registry,
    config: { capabilityExposure: "grouped", taskType: "interactive" },
    runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
    branchGeneration: 2,
    getPlanEnabled: () => false,
  } as unknown as AgentRuntimeInternal;
  const state = {
    input: "继续",
    turnTraceContext: {},
    turnRequestState: {
      entries: [{ message: { role: "user", content: "继续" }, metadata: { source: "real_user" } }],
    },
  } as unknown as RegularTurnLoopState;
  const names = () =>
    projectTurnCapabilities(runtime, state, registry.toContracts()).map((t) => t.name);
  return { runtime, state, names };
}

test("current-branch running tasks and retained terminal results pin controls, old branches do not", () => {
  for (const type of ["local_bash", "local_agent", "local_dynamic_workflow"] as const)
    for (const status of ["running", "completed"] as const) {
      const f = fixture();
      f.runtime.runtimeTaskRegistry.register({
        taskId: "task",
        agentId: "task",
        agentType: "test",
        description: "fixture",
        startedAt: new Date(),
        branchGeneration: 2,
        isBackgrounded: true,
        type,
        status,
        notified: true,
      });
      assert.ok(f.names().includes("TaskOutput"));
      assert.ok(f.names().includes("TaskStop"));
      if (type === "local_dynamic_workflow")
        for (const name of ["ResolveWorkflowQuestion", "ResumeWorkflowRun", "GetWorkflowRun"])
          assert.ok(f.names().includes(name));
    }
  const f = fixture();
  f.runtime.runtimeTaskRegistry.register({
    taskId: "old",
    agentId: "old",
    agentType: "test",
    description: "fixture",
    startedAt: new Date(),
    branchGeneration: 1,
    type: "local_dynamic_workflow",
    status: "running",
  });
  assert.deepEqual(f.names(), ["ToolSearch", "Read", "Agent"]);
});

test("existing plan mode pins the exit tool even without user planning keywords", () => {
  const f = fixture();
  f.runtime.getPlanEnabled = () => true;
  assert.ok(f.names().includes("ExitPlanMode"));
});

test("dependency expansion stays stable during a turn and reselects after the dependency ends", () => {
  const f = fixture();
  f.runtime.getPlanEnabled = () => true;
  assert.ok(f.names().includes("ExitPlanMode"));
  f.runtime.getPlanEnabled = () => false;
  assert.ok(f.names().includes("ExitPlanMode"));
  f.state.capabilityExposure = undefined;
  assert.deepEqual(f.names(), ["ToolSearch", "Read", "Agent"]);
});

test("recent structured calls restore context automatically; arbitrary bodies, attachments and distant calls do not", () => {
  for (const [toolName, expected] of [
    ["Agent", ["Agent", "TaskOutput", "TaskStop", "SendMessage"]],
    ["Task", ["Agent", "TaskOutput", "TaskStop", "SendMessage"]],
    ["EnterPlanMode", ["EnterPlanMode", "ExitPlanMode"]],
    ["GetWorkflowRun", ["GetWorkflowRun", "ResolveWorkflowQuestion", "ResumeWorkflowRun"]],
    ["WebFetch", ["WebFetch"]],
    ["VideoInspect", ["VideoInspect"]],
    ["mcp__node_repl__js", ["mcp__node_repl__js"]],
  ] as const) {
    const f = fixture();
    f.state.turnRequestState.entries.unshift({
      message: {
        role: "tool",
        content: "completed",
        toolCallId: "call",
        toolName,
        isError: false,
      },
    });
    const exposed = f.names();
    for (const name of expected) assert.ok(exposed.includes(name), `${toolName} -> ${name}`);
  }
  const f = fixture();
  f.state.turnRequestState.entries.unshift(
    { message: { role: "tool", toolCallId: "old", toolName: "WebFetch", content: "old" } },
    ...Array.from({ length: 32 }, () => ({
      message: { role: "assistant" as const, content: "ReadSessionContext WebFetch Agent" },
    })),
    {
      kind: "attachment",
      source: "memory_recall",
      content: "WebFetch Agent SendMessage TaskOutput 工作流",
    } as never,
    {
      message: {
        role: "tool",
        toolCallId: "read",
        toolName: "Read",
        content: "WebFetch Agent SendMessage TaskOutput 工作流",
      },
    },
    {
      message: {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "hidden", name: "WebFetch", input: {} },
          { id: "failed-agent", name: "Agent", input: {} },
        ],
      },
    },
    {
      message: {
        role: "tool",
        toolCallId: "hidden",
        toolName: "WebFetch",
        content: "rejected",
        isError: true,
      },
    },
    {
      message: {
        role: "tool",
        toolCallId: "failed-agent",
        toolName: "Agent",
        content: "failed",
        isError: true,
      },
    },
  );
  assert.deepEqual(f.names(), ["ToolSearch", "Read", "Agent"]);
});
