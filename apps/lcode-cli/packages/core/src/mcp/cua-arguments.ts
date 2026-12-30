import type { McpToolDescriptor } from "@lcode/contracts";
import { LCODE_CUA_OFFICIAL_MCP_NAMESPACE_NAME as LCODE_CUA_OFFICIAL_MCP_SERVER_NAME } from "@lcode/shared";

export function isLCodeCuaGetAppState(
  descriptor: Pick<McpToolDescriptor, "serverName" | "toolName">,
): boolean {
  if (descriptor.toolName.trim().toLowerCase().replace(/-/g, "_") !== "get_app_state") {
    return false;
  }

  const serverName = descriptor.serverName.trim().toLowerCase().replace(/_/g, "-");
  return (
    descriptor.serverName === LCODE_CUA_OFFICIAL_MCP_SERVER_NAME ||
    serverName === "lcode-cua" ||
    serverName === "computer-use" ||
    (serverName.includes("lcode-cua") && serverName.includes("computer-use"))
  );
}

function toRecordInput(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return {};
}

export function toMcpRuntimeArguments(
  input: unknown,
  stripCuaUserTitle: boolean,
): Record<string, unknown> {
  const argumentsRecord = toRecordInput(input);
  if (!stripCuaUserTitle || !("title" in argumentsRecord)) return argumentsRecord;

  const runtimeArguments = { ...argumentsRecord };
  delete runtimeArguments.title;
  return runtimeArguments;
}
