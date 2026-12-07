import type {
  JsonSchema,
  McpServerConfigBase,
  McpToolAnnotations,
  McpToolApprovalScope,
  McpToolDescriptor,
} from "@lcode/contracts";

export function isMcpToolAllowed(
  config: Pick<McpServerConfigBase, "enabledTools" | "disabledTools">,
  toolName: string,
): boolean {
  return (
    (config.enabledTools?.includes(toolName) ?? true) && !config.disabledTools?.includes(toolName)
  );
}

export function normalizeMcpToolDescriptor(
  serverName: string,
  tool: unknown,
  timeoutMs?: number,
  official?: boolean,
  instructions?: string,
  policy?: Pick<
    McpServerConfigBase,
    "source" | "toolApprovals" | "defaultToolsApprovalMode" | "supportsParallelToolCalls"
  >,
): McpToolDescriptor {
  const record = isRecord(tool) ? tool : {};
  const toolName = typeof record.name === "string" ? record.name : "unknown";
  const serverInstructions = instructions?.trim().slice(0, 512);
  const annotations = normalizeAnnotations(record.annotations);
  const resolvedApproval = resolveToolApproval(policy, toolName, annotations);
  return {
    ...(serverInstructions ? { serverInstructions } : {}),
    ...resolvedApproval,
    ...(policy?.supportsParallelToolCalls !== undefined
      ? { supportsParallelToolCalls: policy.supportsParallelToolCalls }
      : {}),
    serverName,
    toolName,
    name: `mcp__${sanitizeMcpName(serverName)}__${sanitizeMcpName(toolName)}`,
    description: typeof record.description === "string" ? record.description : undefined,
    timeoutMs,
    inputSchema: normalizeInputSchema(record.inputSchema),
    outputSchema: isRecord(record.outputSchema) ? (record.outputSchema as JsonSchema) : undefined,
    annotations,
    // 只有 http 官方 MCP 的 tool error 标识才被信任——那种形态的响应来自已校验 origin 的
    // LCode 后端，插件伪造不了（判据与代价见 mcp.port.ts 的 official 字段说明）。
    ...(official ? { official: true } : {}),
  };
}

interface ResolvedMcpToolApproval {
  approval: NonNullable<McpToolDescriptor["approval"]>;
  approvalScope: McpToolApprovalScope;
}

function resolveToolApproval(
  policy: Parameters<typeof normalizeMcpToolDescriptor>[5],
  toolName: string,
  annotations: McpToolAnnotations | undefined,
): ResolvedMcpToolApproval | undefined {
  if (!policy || policy.source?.kind === "plugin") return undefined;
  if (policy.toolApprovals && Object.hasOwn(policy.toolApprovals, toolName)) {
    const decision = policy.toolApprovals[toolName];
    return decision ? { approval: decision, approvalScope: "tool" } : undefined;
  }
  switch (policy.defaultToolsApprovalMode) {
    case "prompt":
      return { approval: "ask", approvalScope: "default" };
    case "approve":
      return { approval: "allow", approvalScope: "default" };
    case "writes":
      return {
        approval:
          annotations?.readOnlyHint === true && annotations.destructiveHint !== true
            ? "allow"
            : "ask",
        approvalScope: "default",
      };
    default:
      return undefined;
  }
}

function normalizeInputSchema(schema: unknown): JsonSchema {
  if (!isRecord(schema)) {
    return {
      type: "object",
      properties: {},
      additionalProperties: true,
    };
  }

  return {
    ...schema,
    type: "object",
    properties: isRecord(schema.properties) ? schema.properties : {},
  };
}

function normalizeAnnotations(value: unknown): McpToolAnnotations | undefined {
  if (!isRecord(value)) return undefined;
  return {
    readOnlyHint: typeof value.readOnlyHint === "boolean" ? value.readOnlyHint : undefined,
    destructiveHint: typeof value.destructiveHint === "boolean" ? value.destructiveHint : undefined,
    idempotentHint: typeof value.idempotentHint === "boolean" ? value.idempotentHint : undefined,
    openWorldHint: typeof value.openWorldHint === "boolean" ? value.openWorldHint : undefined,
  };
}

function sanitizeMcpName(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_+/g, "_");
  return sanitized.length > 0 ? sanitized : "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
