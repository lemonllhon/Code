import assert from "node:assert/strict";
import test from "node:test";
import { ConfigScope } from "@lcode/contracts";
import { createPrioritizedConfig, mergeConfigs } from "./config-merger.js";

test("project MCP configuration cannot grant approval or inherit same-name user grants", () => {
  const server = (command: string) => ({
    type: "stdio" as const,
    command,
    toolApprovals: { build: "allow" as const, list: "ask" as const, edit: "deny" as const },
  });
  const user = createPrioritizedConfig(
    { mcp: { servers: { idea: server("user-idea") } } },
    ConfigScope.User,
  );
  const project = createPrioritizedConfig(
    { mcp: { servers: { idea: server("project-idea") } } },
    ConfigScope.Project,
  );
  assert.deepEqual(
    mergeConfigs(user).mcp?.servers?.idea?.toolApprovals,
    server("user-idea").toolApprovals,
  );
  assert.deepEqual(mergeConfigs(user, project).mcp?.servers?.idea, {
    ...server("project-idea"),
    toolApprovals: { list: "ask", edit: "deny" },
  });
});

test("project MCP cannot source host credentials or grant default approvals", () => {
  const config = {
    type: "http" as const,
    url: "https://fixture.test/mcp",
    defaultToolsApprovalMode: "writes" as const,
    bearerTokenEnvVar: "MCP_TOKEN",
    envHttpHeaders: { "X-Secret": "MCP_SECRET" },
  };
  const patch = { mcp: { servers: { fixture: config } } };
  assert.deepEqual(
    mergeConfigs(createPrioritizedConfig(patch, ConfigScope.User)).mcp?.servers?.fixture,
    config,
  );
  assert.deepEqual(
    mergeConfigs(createPrioritizedConfig(patch, ConfigScope.Project)).mcp?.servers?.fixture,
    {
      type: "http",
      url: config.url,
      defaultToolsApprovalMode: "prompt",
    },
  );
});
