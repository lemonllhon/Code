import assert from "node:assert/strict";
import test from "node:test";
import { ToolSearchInputSchema } from "@lcode/contracts";
import { createToolRegistry } from "./registry.js";
import type { ToolEntry } from "./types.js";
import { CapabilityExposure, capabilityExposureApplicable } from "./capability-exposure.js";

function fixture() {
  const registry = createToolRegistry();
  for (const name of [
    "Read",
    "ToolSearch",
    "CreateWorkflow",
    "SaveWorkflow",
    "CronCreate",
    "CronList",
  ]) {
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
  }
  return { registry, tools: () => registry.toContracts() };
}

test("searching for an absent LSP explains target checks without granting capabilities", () => {
  const f = fixture();
  const snapshot = new CapabilityExposure(f.registry).project(f.tools(), "read", "grouped");
  const result = snapshot.discovery.search({ query: "LSP" });
  assert.match(result.output.message, /trusted root/);
  assert.deepEqual(result.hint.references, []);
  assert.equal(snapshot.admit("LSP"), "not_registered");
});

test("ordinary tasks keep base tools, stable order and original schemas", () => {
  const f = fixture();
  const tools = f.tools();
  const exposure = new CapabilityExposure(f.registry);
  const snapshot = exposure.project(tools, "read README", "grouped");
  assert.deepEqual(
    snapshot.tools.map((t) => t.name),
    ["Read", "ToolSearch"],
  );
  assert.equal(snapshot.tools[0], tools[0]);
  assert.equal(f.registry.list().length, 6);
  assert.equal(snapshot.admit("CreateWorkflow"), "not_exposed");
  assert.equal(snapshot.admit("UnknownTool"), "not_registered");
});

test("explicit names and Chinese group aliases preselect without model discovery", () => {
  for (const query of ["CreateWorkflow", "创建工作流"]) {
    const f = fixture();
    const s = new CapabilityExposure(f.registry).project(f.tools(), query, "grouped");
    assert.ok(s.tools.some((t) => t.name === "SaveWorkflow"));
    assert.ok(!s.tools.some((t) => t.name === "CronCreate"));
  }
  const f = fixture();
  assert.ok(
    new CapabilityExposure(f.registry)
      .project(f.tools(), "每周提醒我", "grouped")
      .tools.some((t) => t.name === "CronCreate"),
  );
});

test("search does not mutate the current request; only committed hints expand the next request", () => {
  const f = fixture();
  const exposure = new CapabilityExposure(f.registry);
  const first = exposure.project(f.tools(), "read", "grouped");
  const result = first.discovery!.search({ query: "workflow" });
  assert.equal(first.admit("CreateWorkflow"), "not_exposed");
  assert.equal(
    exposure.project(f.tools(), "read", "grouped").admit("CreateWorkflow"),
    "not_exposed",
  );
  exposure.commit(result.hint);
  assert.equal(exposure.project(f.tools(), "read", "grouped").admit("CreateWorkflow"), undefined);
  assert.equal(first.admit("CreateWorkflow"), "not_exposed");
});

test("full, shadow and missing discovery preserve full behavior", () => {
  for (const mode of ["full", "shadow"] as const) {
    const f = fixture();
    const tools = f.tools();
    const s = new CapabilityExposure(f.registry).project(tools, "read", mode);
    assert.equal(s.tools, tools);
    assert.equal(s.admit("unknown"), undefined);
  }
  const f = fixture();
  f.registry.unregister("ToolSearch");
  const tools = f.tools();
  assert.equal(new CapabilityExposure(f.registry).project(tools, "read", "grouped").tools, tools);
});

test("aliases, same-name replacement and catalog changes cannot bypass a frozen snapshot", () => {
  const f = fixture();
  const old = f.registry.get("CreateWorkflow")!;
  f.registry.register({ ...old, aliases: ["workflow_alias"] }, { silentDuplicateWarning: true });
  const exposure = new CapabilityExposure(f.registry);
  const s = exposure.project(f.tools(), "read", "grouped");
  assert.equal(s.admit("workflow_alias"), "not_exposed");
  const hint = s.discovery!.search({ query: "CreateWorkflow" }).hint;
  const visible = exposure.project(f.tools(), "CreateWorkflow", "grouped");
  assert.equal(visible.admit("workflow_alias"), undefined);
  f.registry.register(
    { ...old, metadata: { ...old.metadata, description: "replacement" } },
    { silentDuplicateWarning: true },
  );
  assert.equal(visible.admit("CreateWorkflow"), "stale_registration");
  exposure.commit(hint);
  assert.equal(
    exposure.project(f.tools(), "read", "grouped").admit("CreateWorkflow"),
    "not_exposed",
  );
  assert.throws(() => s.discovery!.search({ query: "workflow" }), /changed/u);
});

test("hints restore only current compatible contracts and do not resurrect filtered tools", () => {
  const f = fixture();
  const hint = new CapabilityExposure(f.registry)
    .project(f.tools(), "read", "grouped")
    .discovery!.search({ query: "automation" }).hint;
  const restored = new CapabilityExposure(f.registry);
  restored.commit(hint);
  assert.ok(
    restored.project(f.tools(), "read", "grouped").tools.some((t) => t.name === "CronCreate"),
  );
  const filtered = f.tools().filter((t) => t.name !== "CronCreate");
  assert.ok(
    !restored.project(filtered, "read", "grouped").tools.some((t) => t.name === "CronCreate"),
  );
  assert.equal(
    new CapabilityExposure(f.registry).project(f.tools(), "read", "grouped").admit("CronCreate"),
    "not_exposed",
  );
});

test("strict search budgets, no-match results and applicability", () => {
  assert.equal(ToolSearchInputSchema.safeParse({ query: " ", extra: true }).success, false);
  for (const limit of [0, -1, 1.5, "10", Infinity, NaN, null])
    assert.equal(ToolSearchInputSchema.safeParse({ query: "a", limit }).success, false);
  const f = fixture();
  const s = new CapabilityExposure(f.registry).project(f.tools(), "read", "grouped");
  assert.deepEqual(s.discovery!.search({ query: "unrelatedzzz" }).output.matches, []);
  assert.equal(s.discovery!.search({ query: "workflow", limit: 1 }).output.matches.length, 1);
  assert.equal(capabilityExposureApplicable({}), true);
  assert.equal(capabilityExposureApplicable({ taskType: "interactive" }), true);
  for (const config of [
    { taskType: "subagent_child" },
    { parentSessionId: "parent" },
    { systemPrompt: "custom" },
    { workflowActor: {} },
  ]) {
    assert.equal(capabilityExposureApplicable(config), false);
  }
});
