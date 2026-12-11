import assert from "node:assert/strict";
import test from "node:test";
import { lcodeProjectPromptConfigParamsSchema, lcodeProtocolMethods } from "@lcode/shared";
import { CapabilityExposure } from "../../core/src/tool/capability-exposure.js";
import { ToolRegistryImpl } from "../../core/src/tool/registry.js";
import { createToolExecutor } from "../../core/src/tool/executor/impl.js";
import { PermissionService } from "../../core/src/permission/service.js";
import { registerBuiltInTools } from "../../core/src/tool/handlers/index.js";
import { createManagePromptConfigTool } from "../../core/src/tool/handlers/manage-prompt-config.js";
import type { ToolExecutionContext } from "../../core/src/tool/types.js";
import { createProjectPromptConfigPort } from "../src/lcode-protocol/project-prompt-config.js";

const context = {
  abortSignal: new AbortController().signal,
  traceId: "trace-test",
} as ToolExecutionContext;
const apply = {
  action: "apply",
  target: "personalRule",
  expectedRevision: "rev-1",
  changes: { content: "Use checks" },
} as const;

test("inspect and approved apply use the bound session, preserve revision and propagate Host failures exactly once", async () => {
  const sent: unknown[] = [];
  const conflict = new Error("revision conflict");
  const port = createProjectPromptConfigPort(
    {
      requestClient: async (method, params, schema, options) => {
        assert.equal(method, "session/projectPromptConfig");
        assert.equal(options?.signal, context.abortSignal);
        assert.equal(options?.trace?.traceId, context.traceId);
        sent.push(params);
        if (sent.length > 1) throw conflict;
        return schema.parse({ revision: "rev-1", snapshot: { content: "old" } });
      },
    },
    "bound",
  );
  const entry = createManagePromptConfigTool(port);
  const inspect = { action: "inspect", target: "personalRule" };
  assert.deepEqual(await entry.handler(inspect, context), {
    revision: "rev-1",
    snapshot: { content: "old" },
  });
  assert.equal(entry.resolvePermissionCapability!(inspect, context)?.readOnly, true);
  assert.equal(entry.resolvePermissionCapability!(inspect, context)?.needsApproval, false);
  assert.equal(entry.resolvePermissionCapability!(inspect, context)?.concurrentSafe, true);
  assert.equal(entry.metadata.needsApproval, true);
  assert.equal(entry.permission.needsApproval, true);
  await assert.rejects(
    async () => entry.handler(apply, context),
    (err) => err === conflict,
  );
  assert.deepEqual(sent, [
    { sessionId: "bound", ...inspect },
    { sessionId: "bound", ...apply },
  ]);
});

test("invalid scopes, spoofed session, malformed writes and unattended calls never reach the Host", async () => {
  let calls = 0;
  const entry = createManagePromptConfigTool(async () => {
    calls++;
    return { revision: "r1", snapshot: {} };
  });
  for (const input of [
    { action: "inspect", sessionId: "other" },
    { action: "inspect", target: "AGENTS.md" },
    { action: "inspect", changes: {} },
    { ...apply, expectedRevision: " " },
    { ...apply, target: undefined },
    { ...apply, changes: {} },
  ]) {
    await assert.rejects(async () => entry.handler(input, context));
  }
  for (const patch of [{ automationTurn: true }, { runtimeScope: "subagent" as const }]) {
    await assert.rejects(
      async () => entry.handler(apply, { ...context, ...patch }),
      /interactive/i,
    );
  }
  await assert.rejects(async () =>
    entry.handler({ action: "inspect" }, { ...context, abortSignal: AbortSignal.abort() }),
  );
  assert.equal(calls, 0);
  assert.equal(lcodeProtocolMethods.projectPromptConfig, "session/projectPromptConfig");
  assert.equal(
    lcodeProjectPromptConfigParamsSchema.safeParse({
      ...apply,
      sessionId: "bound",
      workspace: "/other",
    }).success,
    false,
  );
});

test("registration needs a Host port and honors explicit tool visibility", () => {
  const names: string[] = [];
  const registry = {
    register: (entry: ReturnType<typeof createManagePromptConfigTool>) =>
      names.push(entry.metadata.name),
  };
  const port = async () => ({ revision: "rev-1", snapshot: {} });
  registerBuiltInTools(registry, { allowedTools: ["ManagePromptConfig"] });
  registerBuiltInTools(registry, {
    projectPromptConfig: port,
    disallowedTools: ["ManagePromptConfig"],
  });
  assert.ok(!names.includes("ManagePromptConfig"));
  registerBuiltInTools(registry, {
    projectPromptConfig: port,
    allowedTools: ["ManagePromptConfig"],
  });
  assert.ok(names.includes("ManagePromptConfig"));
});

test("grouped discovery admits the schema on the next request, and executor denial prevents writes", async () => {
  const registry = new ToolRegistryImpl();
  const calls: string[] = [];
  const approvals: string[] = [];
  registerBuiltInTools(registry, {
    includeToolSearch: true,
    projectPromptConfig: async (input) => {
      calls.push(input.action);
      return { revision: "r1", snapshot: {} };
    },
  });
  const exposure = new CapabilityExposure(registry);
  const tools = registry.toContracts();
  const first = exposure.project(tools, "read README", "grouped");
  assert.equal(first.admit("ManagePromptConfig"), "not_exposed");
  const found = first.discovery!.search({ query: "ManagePromptConfig" });
  assert.equal(found.output.matches[0]?.name, "ManagePromptConfig");
  exposure.commit(found.hint);
  assert.equal(
    exposure.project(tools, "read README", "grouped").admit("ManagePromptConfig"),
    undefined,
  );
  const executor = createToolExecutor({
    registry,
    sessionId: "bound" as never,
    getMode: () => "build",
    permissionService: new PermissionService(),
    permissionBroker: {
      requestPermission: async (request) => {
        approvals.push(request.toolCallId);
        return { decision: request.toolCallId === "approved" ? "allow" : "deny" };
      },
    },
    emitEvent: async () => {},
  });
  const run = (id: string, input: unknown) =>
    executor.execute({ id, name: "ManagePromptConfig", input } as never);
  assert.equal((await run("read", { action: "inspect" })).success, true);
  assert.equal((await run("write", apply)).success, false);
  assert.equal((await run("approved", apply)).success, true);
  assert.deepEqual(approvals, ["write", "approved"]);
  assert.deepEqual(calls, ["inspect", "apply"]);
});
