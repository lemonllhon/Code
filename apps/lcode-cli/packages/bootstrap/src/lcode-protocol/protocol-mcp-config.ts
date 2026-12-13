import type { McpServerConfig } from "@lcode/contracts";
import {
  readMcpCredentialReferences,
  readMcpServerPolicy,
  type LCodeProtocolMcpServer,
} from "@lcode/shared";

export function protocolMcpServersToRuntimeMcpConfig(
  servers: LCodeProtocolMcpServer[] | undefined,
): { enabled: true; servers: Record<string, McpServerConfig> } | undefined {
  // 根因：UI 禁用全部 MCP 服务并传空数组 `[]` 时，旧逻辑返回 undefined 会令 runtime-config 回退加载磁盘 `~/.lcode` 配置。
  // 修复依据：仅 undefined 代表未提供覆盖；显式空数组保留为空字典覆盖。
  if (!servers) {
    return undefined;
  }

  const runtimeServers: Record<string, McpServerConfig> = {};
  for (const server of servers) {
    const { startupTimeoutMs, versionProbeTimeoutMs, enabledTools, disabledTools, toolApprovals } =
      server;
    const policy = {
      ...readMcpServerPolicy(server, true),
      ...(startupTimeoutMs !== undefined ? { startupTimeoutMs } : {}),
      ...(versionProbeTimeoutMs !== undefined ? { versionProbeTimeoutMs } : {}),
      ...(enabledTools !== undefined ? { enabledTools } : {}),
      ...(disabledTools !== undefined ? { disabledTools } : {}),
      ...(toolApprovals !== undefined ? { toolApprovals } : {}),
    };
    if ("command" in server) {
      runtimeServers[server.name] = {
        ...policy,
        type: "stdio",
        command: server.command,
        args: server.args,
        ...(server.cwd !== undefined ? { cwd: server.cwd } : {}),
        env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
        // LCode Protocol 的 mcpServers 是 session/runtime 和状态查询的完整覆盖配置。
        // 这里如果不还原 timeoutMs，UI 保存的超时会在真实工具初始化或 mcp/list 探测前丢失。
        ...(server.timeoutMs !== undefined ? { timeoutMs: server.timeoutMs } : {}),
        ...(server.isolation !== undefined ? { isolation: server.isolation } : {}),
        ...(server.protocolVersion !== undefined
          ? { protocolVersion: server.protocolVersion }
          : {}),
      };
      continue;
    }
    runtimeServers[server.name] = {
      ...policy,
      type: server.type,
      ...readMcpCredentialReferences(server, true),
      url: server.url,
      headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])),
      ...(server.oauth !== undefined ? { oauth: server.oauth } : {}),
      // HTTP/SSE MCP 也复用同一条 protocol 覆盖链路，需和 stdio 一样保留超时。
      ...(server.timeoutMs !== undefined ? { timeoutMs: server.timeoutMs } : {}),
      ...(server.isolation !== undefined ? { isolation: server.isolation } : {}),
      ...(server.protocolVersion !== undefined ? { protocolVersion: server.protocolVersion } : {}),
    };
  }

  return { enabled: true, servers: runtimeServers };
}
