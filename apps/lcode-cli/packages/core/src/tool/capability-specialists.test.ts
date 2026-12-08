import assert from "node:assert/strict";
import test from "node:test";
import {
  CAPABILITY_DISCOVERY_MAX_REFERENCES,
  CapabilityDiscoveryHintSchema,
  ToolSearchOutputSchema,
} from "@lcode/contracts";
import { CapabilityExposure } from "./capability-exposure.js";
import { createToolRegistry } from "./registry.js";
import type { ToolEntry } from "./types.js";
import { registerBuiltInTools } from "./handlers/index.js";

const BASE = [
  "Read",
  "Write",
  "Edit",
  "Bash",
  "Git",
  "AskUserQuestion",
  "Skill",
  "TodoRead",
  "TodoWrite",
  "ToolSearch",
  "Agent",
];
const MEMORY = [
  "MemorySearch",
  "MemoryReview",
  "MemoryHistory",
  "SessionHistorySearch",
  "ReadSessionContext",
];
const COLLABORATION = ["TaskOutput", "TaskStop", "SendMessage"];
const PLANNING = ["EnterPlanMode", "ExitPlanMode"];
const WORKFLOW = [
  "CreateWorkflow",
  "AmendWorkflow",
  "SaveWorkflow",
  "EvalWorkflowSnippet",
  "ListWorkflowRuns",
  "GetWorkflowRun",
  "ResumeWorkflowRun",
  "ResolveWorkflowQuestion",
  "ListSavedWorkflows",
  "ListModels",
];

function fixture(
  names = [
    ...BASE,
    ...MEMORY,
    ...COLLABORATION,
    ...PLANNING,
    ...WORKFLOW.slice(4),
    "WebFetch",
    "VideoInspect",
    "mcp__node_repl__js",
  ],
) {
  const registry = createToolRegistry();
  for (const name of names)
    registry.register({
      metadata: {
        name,
        description: `${name} description`,
        readOnly: true,
        destructive: false,
        concurrentSafe: true,
        sideEffectScope: "none",
        riskLevel: "low",
        needsApproval: false,
      },
      inputSchema: { type: "object", properties: {} },
      handler: async () => name,
    } as ToolEntry);
  return { registry, tools: registry.toContracts() };
}

test("30-tool idle baseline keeps foundational (including Agent) and protected memory tools with original contracts", () => {
  const f = fixture();
  assert.equal(f.tools.length, 30);
  const snapshot = new CapabilityExposure(f.registry).project(f.tools, "read README", "grouped");
  assert.deepEqual(
    snapshot.tools.map((t) => t.name),
    [...BASE, ...MEMORY],
  );
  assert.equal(snapshot.admit("Agent"), undefined);
  for (const name of COLLABORATION) assert.equal(snapshot.admit(name), "not_exposed", name);
  assert.equal(f.registry.list().length, 30);
  for (const tool of snapshot.tools)
    assert.equal(
      tool,
      f.tools.find((t) => t.name === tool.name),
    );
});

test("contextual intent preselects specialists without an explicit load request", () => {
  const cases = [
    ["请分工并行检查", COLLABORATION],
    ["delegate to agents", COLLABORATION],
    ["先制定实现方案", PLANNING],
    ["make a plan", PLANNING],
    ["处理工作流中的问题", WORKFLOW.slice(4)],
    ["总结 https://example.test/guide", ["WebFetch"]],
    ["阅读网页内容", ["WebFetch"]],
    ["分析这段视频", ["VideoInspect"]],
    ["inspect clip.mp4", ["VideoInspect"]],
    ["用浏览器检查页面", ["mcp__node_repl__js"]],
    ["calculate the totals", ["mcp__node_repl__js"]],
    ["TaskStop", COLLABORATION],
    ["mcp__node_repl__js", ["mcp__node_repl__js"]],
  ] as const;
  for (const [query, expected] of cases) {
    const f = fixture();
    const snapshot = new CapabilityExposure(f.registry).project(f.tools, query, "grouped");
    for (const name of expected) assert.equal(snapshot.admit(name), undefined, `${query}: ${name}`);
    for (const name of MEMORY) assert.equal(snapshot.admit(name), undefined);
  }
});

test("filenames, identifiers and ordinary verbs do not expand unrelated schemas for the turn", () => {
  const f = fixture();
  for (const query of [
    "Read AGENTS.md",
    "请查看 docs/DESIGN.md",
    "Replace a word and reply briefly",
    "Read AgentFactory and replace its default",
  ]) {
    const exposure = new CapabilityExposure(f.registry);
    for (const prompt of [query, "continue"]) {
      const snapshot = exposure.project(f.tools, prompt, "grouped");
      assert.deepEqual(
        snapshot.tools.map((tool) => tool.name),
        [...BASE, ...MEMORY],
        query,
      );
    }
  }
  const explicit = new CapabilityExposure(f.registry).project(
    f.tools,
    "请用Agent核对 AGENTS.md，并制定计划",
    "grouped",
  );
  for (const tool of [...COLLABORATION, ...PLANNING]) assert.equal(explicit.admit(tool), undefined);
});

test("search result limit does not truncate the ten-tool workflow restore hint", () => {
  const f = fixture([...BASE, ...MEMORY, ...WORKFLOW]);
  const initial = new CapabilityExposure(f.registry).project(f.tools, "inspect", "grouped");
  const result = initial.discovery!.search({ query: "workflow", limit: 1 });
  assert.equal(result.output.matches.length, 1);
  assert.equal(result.hint.references.length, 10);
  assert.ok(CapabilityDiscoveryHintSchema.safeParse(result.hint).success);
  assert.ok(ToolSearchOutputSchema.safeParse(result.output).success);
  const restored = new CapabilityExposure(f.registry);
  restored.commit(result.hint);
  const next = restored.project(
    f.tools.filter((t) => t.name !== "ResumeWorkflowRun"),
    "inspect",
    "grouped",
  );
  for (const name of WORKFLOW.filter((n) => n !== "ResumeWorkflowRun"))
    assert.equal(next.admit(name), undefined);
  assert.equal(next.admit("ResumeWorkflowRun"), "not_exposed");
  assert.equal(initial.admit("GetWorkflowRun"), "not_exposed");
});

test("a workflow operation outranks other matches from the same group before limiting results", () => {
  const f = fixture([...BASE, ...WORKFLOW]);
  const initial = new CapabilityExposure(f.registry).project(f.tools, "inspect", "grouped");
  for (const [query, name] of [
    ["workflow", "CreateWorkflow"],
    ["resume workflow", "ResumeWorkflowRun"],
    ["list saved workflows", "ListSavedWorkflows"],
    ["恢复工作流", "ResumeWorkflowRun"],
    ["列出已保存的工作流", "ListSavedWorkflows"],
  ] as const) {
    const { output, hint } = initial.discovery!.search({ query, limit: 1 });
    assert.equal(output.matches[0]?.name, name);
    assert.equal(hint.references.length, WORKFLOW.length);
    assert.equal(initial.admit(name), "not_exposed");
  }
  const plans = fixture([...BASE, ...PLANNING]);
  const search = new CapabilityExposure(plans.registry).project(plans.tools, "inspect", "grouped")
    .discovery!.search;
  assert.equal(search({ query: "退出计划模式", limit: 1 }).output.matches[0]?.name, "ExitPlanMode");

  const collab = fixture([...BASE, ...COLLABORATION]);
  const collabSearch = new CapabilityExposure(collab.registry).project(
    collab.tools,
    "inspect",
    "grouped",
  ).discovery!.search;
  for (const [query, name] of [
    ["停止后台任务", "TaskStop"],
    ["查看任务输出", "TaskOutput"],
    ["给子代理发消息", "SendMessage"],
  ] as const) {
    const { output, hint } = collabSearch({ query, limit: 1 });
    assert.equal(output.matches[0]?.name, name, query);
    assert.equal(hint.references.length, COLLABORATION.length, query);
  }
});

test("each new specialist is discoverable, committed only for the next boundary, and resets in a fresh turn", () => {
  const cases = [
    ["collaboration", "SendMessage"],
    ["planning", "ExitPlanMode"],
    ["web", "WebFetch"],
    ["video", "VideoInspect"],
    ["repl", "mcp__node_repl__js"],
  ] as const;
  for (const [query, name] of cases) {
    const f = fixture();
    const exposure = new CapabilityExposure(f.registry);
    const initial = exposure.project(f.tools, "inspect", "grouped");
    const found = initial.discovery!.search({ query, limit: 1 });
    assert.ok(found.hint.references.some((r) => r.name === name));
    assert.ok(ToolSearchOutputSchema.safeParse(found.output).success);
    assert.equal(initial.admit(name), "not_exposed");
    exposure.commit(found.hint);
    assert.equal(exposure.project(f.tools, "inspect", "grouped").admit(name), undefined);
    assert.equal(
      new CapabilityExposure(f.registry).project(f.tools, "inspect", "grouped").admit(name),
      "not_exposed",
    );
  }
});

test("unknown extensions remain visible and full/shadow/missing search preserve the original array", () => {
  const f = fixture([...BASE, "ExtensionTool", "WebFetch"]);
  assert.equal(
    new CapabilityExposure(f.registry)
      .project(f.tools, "inspect", "grouped")
      .admit("ExtensionTool"),
    undefined,
  );
  for (const mode of ["full", "shadow"] as const)
    assert.equal(
      new CapabilityExposure(f.registry).project(f.tools, "inspect", mode).tools,
      f.tools,
    );
  const noSearch = f.tools.filter((t) => t.name !== "ToolSearch");
  assert.equal(
    new CapabilityExposure(f.registry).project(noSearch, "inspect", "grouped").tools,
    noSearch,
  );
});

test("current built-in registrations preserve memory contracts and defer the actual specialist names", () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, {
    includeAgent: true,
    includeSendMessage: true,
    includeSkill: true,
    includeToolSearch: true,
    includeAutomation: true,
    includeDynamicWorkflow: true,
  });
  const tools = registry.toContracts();
  const first = new CapabilityExposure(registry).project(tools, "read README", "grouped");
  for (const name of [...BASE, ...MEMORY]) {
    assert.ok(
      tools.some((t) => t.name === name),
      name,
    );
    assert.equal(first.admit(name), undefined, name);
  }
  for (const name of [...COLLABORATION, ...PLANNING, ...WORKFLOW, "WebFetch", "VideoInspect"]) {
    assert.ok(
      tools.some((t) => t.name === name),
      name,
    );
    assert.equal(first.admit(name), "not_exposed", name);
  }
});

test("expanded reference budget stays strict and remains compatible with old version-one hints", () => {
  const ref = { name: "CronList", fingerprint: "a".repeat(64) };
  assert.ok(CapabilityDiscoveryHintSchema.safeParse({ version: 1, references: [ref] }).success);
  assert.ok(
    !CapabilityDiscoveryHintSchema.safeParse({
      version: 1,
      references: Array(CAPABILITY_DISCOVERY_MAX_REFERENCES + 1).fill(ref),
    }).success,
  );
  assert.ok(!CapabilityDiscoveryHintSchema.safeParse({ version: 2, references: [ref] }).success);
});

test("recent successful Agent or Task context auto-expands collaboration controls without resurrecting disallowed Agent", () => {
  for (const contextTool of ["Agent", "Task"] as const) {
    const f = fixture();
    const snapshot = new CapabilityExposure(f.registry).project(f.tools, "继续", "grouped", [
      contextTool,
    ]);
    for (const name of COLLABORATION)
      assert.equal(snapshot.admit(name), undefined, `${contextTool}: ${name}`);
  }
  const f = fixture();
  const withoutAgent = f.tools.filter((tool) => tool.name !== "Agent");
  const filtered = new CapabilityExposure(f.registry).project(
    withoutAgent,
    "delegate to agents",
    "grouped",
  );
  assert.equal(filtered.admit("Agent"), "not_exposed");
  assert.ok(!filtered.tools.some((tool) => tool.name === "Agent"));
});

test("bounded local preselection leaves late or implicit needs discoverable", () => {
  const f = fixture();
  const snapshot = new CapabilityExposure(f.registry).project(
    f.tools,
    "x".repeat(8_192) + " WebFetch",
    "grouped",
  );
  assert.equal(snapshot.admit("WebFetch"), "not_exposed");
  assert.ok(
    snapshot
      .discovery!.search({ query: "fetch URLs" })
      .hint.references.some((r) => r.name === "WebFetch"),
  );
});

test("tightened group regexes ignore code identifiers and repo paths while grouping built-in js in repl", () => {
  const f = fixture([
    ...BASE,
    ...MEMORY,
    ...COLLABORATION,
    ...PLANNING,
    "CronCreate",
    "WebFetch",
    "VideoInspect",
    "mcp__node_repl__js",
    "js",
  ]);
  const noiseQueries = [
    "Inspect ToolScheduler and scheduleTools in packages/web/src/App.tsx",
    "Check prefetchUser and system-reminder with canRunParallel",
    "Review browser-use-plugin and lemon-video-studio-plugin",
  ];
  for (const query of noiseQueries) {
    const snapshot = new CapabilityExposure(f.registry).project(f.tools, query, "grouped");
    assert.deepEqual(
      snapshot.tools.map((tool) => tool.name),
      [...BASE, ...MEMORY],
      query,
    );
    assert.equal(snapshot.admit("js"), "not_exposed", query);
  }
  const jsQuery = new CapabilityExposure(f.registry).project(
    f.tools,
    "run javascript to compute stats",
    "grouped",
  );
  assert.equal(jsQuery.admit("js"), undefined);
  assert.equal(jsQuery.admit("mcp__node_repl__js"), undefined);
});
