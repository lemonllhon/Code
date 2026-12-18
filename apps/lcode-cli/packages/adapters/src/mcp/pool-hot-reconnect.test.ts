import assert from "node:assert/strict";
import test from "node:test";
import type { McpPort, McpServerStatus, McpToolDescriptor } from "@lcode/contracts";
import { createMcpConnectionPool } from "./pool.js";

test("X10 MCP pool forceReconnect hot-reloads only the target server and refreshes its tools without disrupting siblings", async (t) => {
  const connectCounts = new Map<string, number>();
  const toolSets = new Map<string, string[]>([
    ["alpha", ["tool_v1"]],
    ["beta", ["beta_tool"]],
  ]);

  const pool = createMcpConnectionPool({
    idleGraceMs: 60_000,
    createAdapter({ serverName }): McpPort {
      let currentTools: McpToolDescriptor[] = [];
      let currentStatus: McpServerStatus = {
        status: "disconnected",
        transport: "http",
        toolCount: 0,
        updatedAt: new Date().toISOString(),
      };
      return {
        async connectConfiguredServers() {
          return { statuses: { [serverName]: currentStatus }, tools: currentTools };
        },
        async connectServer(name) {
          connectCounts.set(name, (connectCounts.get(name) ?? 0) + 1);
          const names = toolSets.get(name) ?? [];
          currentTools = names.map((toolName) => ({
            serverName: name,
            name: `mcp__${name}__${toolName}`,
            toolName,
            description: toolName,
            inputSchema: { type: "object" },
          }));
          currentStatus = {
            status: "connected",
            transport: "http",
            toolCount: names.length,
            toolNames: names,
            updatedAt: new Date().toISOString(),
          };
          return currentStatus;
        },
        async disconnectServer() {
          currentStatus = {
            status: "disconnected",
            transport: "http",
            toolCount: 0,
            updatedAt: new Date().toISOString(),
          };
          return currentStatus;
        },
        async status() {
          return { [serverName]: currentStatus };
        },
        async pingServer() {
          return true;
        },
        async listTools() {
          return currentTools;
        },
        async callTool() {
          return { content: [], isError: false };
        },
        async close() {},
      };
    },
  });
  t.after(() => pool.close());

  const lease = pool.acquireLease({ leaseId: "settings" });
  const alphaCfg = { type: "http" as const, url: "http://127.0.0.1:4101/mcp" };
  const betaCfg = { type: "http" as const, url: "http://127.0.0.1:4102/mcp" };

  await lease.connectConfiguredServers({ alpha: alphaCfg, beta: betaCfg });
  assert.equal(connectCounts.get("alpha"), 1);
  assert.equal(connectCounts.get("beta"), 1);

  // 动态新增 alpha 工具；普通 revalidate 在 ping 存活时不会重连，forceReconnect 必须原地重连并刷新工具列表
  toolSets.set("alpha", ["tool_v1", "tool_v2_hot"]);
  await lease.connectServer("alpha", alphaCfg, { revalidate: true, forceReconnect: true });

  assert.equal(connectCounts.get("alpha"), 2, "target server must hot-reconnect");
  assert.equal(connectCounts.get("beta"), 1, "sibling server must remain untouched");
  const statuses = await lease.status();
  assert.deepEqual(statuses.alpha?.toolNames, ["tool_v1", "tool_v2_hot"]);
  assert.equal(statuses.alpha?.toolCount, 2);
});
