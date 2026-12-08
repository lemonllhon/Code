import assert from "node:assert/strict";
import test from "node:test";
import { ToolSearchOutputSchema } from "@lcode/contracts";
import { CapabilityExposure } from "./capability-exposure.js";
import { createToolRegistry } from "./registry.js";
import type { ToolEntry } from "./types.js";

function fixture() {
  const registry = createToolRegistry();
  for (const name of [
    "Read",
    "ToolSearch",
    ...Array.from({ length: 66 }, (_, i) => `mcp__fixture__tool_${i}`),
  ]) {
    const mcp = name.startsWith("mcp__");
    registry.register({
      metadata: {
        name,
        description: mcp ? "反编译函数 decompile function" : name,
        ...(mcp
          ? { mcpPresentation: { serverName: "fixture", toolName: name.split("__")[2] } }
          : {}),
        readOnly: true,
        destructive: false,
        concurrentSafe: true,
        sideEffectScope: "none",
        riskLevel: "low",
        needsApproval: false,
      },
      inputSchema: { type: "object", properties: { address: { type: "string" } } },
      handler: async () => "result",
    } as ToolEntry);
  }
  return { registry, tools: () => registry.toContracts() };
}

test("66 unused MCP schemas stay out of grouped requests; full and missing discovery remain compatible", () => {
  const f = fixture();
  const exposure = new CapabilityExposure(f.registry);
  const tools = f.tools();
  assert.equal(exposure.project(tools, "read README", "grouped").tools.length, 2);
  for (const mode of ["full", "shadow"] as const)
    assert.equal(exposure.project(tools, "read README", mode).tools, tools);
  f.registry.unregister("ToolSearch");
  assert.equal(exposure.project(f.tools(), "read README", "grouped").tools.length, 67);
});

test("MCP search returns bounded individual hits and expands only after commit", () => {
  const f = fixture();
  const exposure = new CapabilityExposure(f.registry);
  const initial = exposure.project(f.tools(), "read README", "grouped");
  for (const query of ["fixture", "decompile", "反编译", "tool_0", "mcp"]) {
    const found = initial.discovery!.search({ query, limit: 1 });
    assert.equal(ToolSearchOutputSchema.safeParse(found.output).success, true);
    assert.equal(found.output.matches.length, 1);
    assert.equal(found.output.matches[0]!.group, "mcp");
    assert.equal(found.hint.references.length, 1, "never expand an entire server");
    assert.equal(initial.admit(found.output.matches[0]!.name), "not_exposed");
  }
  const found = initial.discovery!.search({ query: "mcp__fixture__tool_0", limit: 1 });
  exposure.commit(found.hint);
  const originalTools = f.tools();
  const next = exposure.project(originalTools, "read README", "grouped");
  assert.equal(next.tools.length, 3);
  assert.equal(
    next.tools.at(-1),
    originalTools.find((t) => t.name === "mcp__fixture__tool_0"),
  );
  assert.equal(next.admit("mcp__fixture__tool_0"), undefined);
  assert.equal(next.admit("mcp__fixture__tool_1"), "not_exposed");
  assert.equal(
    new CapabilityExposure(f.registry).project(f.tools(), "read README", "grouped").tools.length,
    2,
  );
});

test("oversized discovery requests return the same ranked tools and references as the cap", () => {
  const f = fixture();
  const initial = new CapabilityExposure(f.registry).project(f.tools(), "read README", "grouped");
  const search = initial.discovery!.search;
  const query = "fixture";
  const capped = search({ query, limit: 8 });
  assert.equal(capped.output.matches.length, 8);
  assert.deepEqual(
    capped.hint.references.map((ref) => ref.name),
    capped.output.matches.map((hit) => hit.name),
  );
  assert.deepEqual(search({ query }).output.matches, capped.output.matches.slice(0, 4));
  for (const limit of [10, Number.MAX_SAFE_INTEGER])
    assert.deepEqual(search({ query, limit }), capped);
});

test("only exact MCP names and successful structured context preselect, not server names", () => {
  const f = fixture();
  for (const [query, context] of [
    ["use mcp__fixture__tool_0", []],
    ["continue", ["mcp__fixture__tool_0"]],
  ] as const) {
    const next = new CapabilityExposure(f.registry).project(f.tools(), query, "grouped", context);
    assert.equal(next.tools.length, 3);
    assert.equal(next.admit("mcp__fixture__tool_0"), undefined);
  }
  assert.equal(
    new CapabilityExposure(f.registry).project(f.tools(), "fixture MCP decompile", "grouped").tools
      .length,
    2,
  );
});

test("MCP hints and aliases obey filtering, fingerprint invalidation and registration provenance", () => {
  const f = fixture();
  const name = "mcp__fixture__tool_0";
  const old = f.registry.get(name)!;
  f.registry.register({ ...old, aliases: ["external_alias"] }, { silentDuplicateWarning: true });
  const exposure = new CapabilityExposure(f.registry);
  const initial = exposure.project(f.tools(), "read README", "grouped");
  const { hint } = initial.discovery!.search({ query: name, limit: 1 });
  assert.equal(initial.admit("external_alias"), "not_exposed");
  exposure.commit(hint);
  const visible = exposure.project(f.tools(), "read README", "grouped");
  assert.equal(visible.admit("external_alias"), undefined);
  assert.equal(
    exposure.project(
      f.tools().filter((t) => t.name !== name),
      "read",
      "grouped",
    ).tools.length,
    2,
  );
  f.registry.register(
    { ...old, metadata: { ...old.metadata, description: "changed" } },
    { silentDuplicateWarning: true },
  );
  assert.equal(visible.admit(name), "stale_registration");
  exposure.commit(hint);
  assert.equal(exposure.project(f.tools(), "read README", "grouped").admit(name), "not_exposed");
  assert.throws(() => initial.discovery!.search({ query: name }), /changed/u);
  const fake = {
    ...old,
    metadata: { ...old.metadata, name: "mcp__fake__extension", mcpPresentation: undefined },
  };
  f.registry.register(fake);
  assert.equal(
    exposure.project(f.tools(), "read README", "grouped").admit(fake.metadata.name),
    undefined,
  );
});

test("child MCP-only projection preserves built-in tools while deferring external schemas", () => {
  const f = fixture();
  const base = f.registry.get("Read")!;
  f.registry.register({ ...base, metadata: { ...base.metadata, name: "CreateWorkflow" } });
  const exposure = new CapabilityExposure(f.registry);
  const first = exposure.project(f.tools(), "read", "grouped", [], "mcp");
  assert.equal(first.tools.length, 3);
  assert.equal(first.admit("CreateWorkflow"), undefined);
  const result = first.discovery!.search({ query: "fixture", limit: 1 });
  exposure.commit(result.hint);
  assert.equal(exposure.project(f.tools(), "read", "grouped", [], "mcp").tools.length, 4);
});

test("compact MCP servers preselect all tools on explicit server reference or recent sibling use without false-triggering common words", () => {
  const registry = createToolRegistry();
  for (const name of ["Read", "ToolSearch"]) {
    registry.register({
      metadata: {
        name,
        description: name,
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
  const registerServer = (serverName: string, count: number) => {
    for (let i = 0; i < count; i += 1) {
      registry.register({
        metadata: {
          name: `mcp__${serverName}__op_${i}`,
          description: `${serverName} operation ${i}`,
          mcpPresentation: { serverName, toolName: `op_${i}` },
          readOnly: true,
          destructive: false,
          concurrentSafe: true,
          sideEffectScope: "none",
          riskLevel: "low",
          needsApproval: false,
        },
        inputSchema: { type: "object", properties: {} },
        handler: async () => "ok",
      } as ToolEntry);
    }
  };
  registerServer("lemon-unr", 6);
  registerServer("figma", 4);
  registerServer("read", 3);

  const tools = registry.toContracts();
  // 普通英文词不会误激活名为 read 的单字 MCP 服务器。
  const idle = new CapabilityExposure(registry).project(tools, "read README", "grouped");
  assert.equal(idle.tools.length, 2);

  // 带连字符的复合 MCP 服务器名直接提及即可首轮整服预选，避免多轮 ToolSearch 触发会话重建。
  const compound = new CapabilityExposure(registry).project(
    tools,
    "用 lemon-unr 反编译函数",
    "grouped",
  );
  assert.equal(compound.tools.length, 8);
  assert.equal(compound.admit("mcp__lemon-unr__op_5"), undefined);
  assert.equal(compound.admit("mcp__figma__op_0"), "not_exposed");

  // 单字服务器名配合 MCP 语义词或显式 mcp__ 前缀时整服预选。
  const cued = new CapabilityExposure(registry).project(tools, "用 figma mcp 导出节点", "grouped");
  assert.equal(cued.tools.length, 6);
  assert.equal(cued.admit("mcp__figma__op_3"), undefined);

  // 近期已成功调用小中型 MCP 服务器工具时，自动带出同服其余工具。
  const recent = new CapabilityExposure(registry).project(tools, "继续", "grouped", [
    "mcp__lemon-unr__op_0",
  ]);
  assert.equal(recent.tools.length, 8);
  assert.equal(recent.admit("mcp__lemon-unr__op_4"), undefined);
});
