import { z } from "zod";

export const mcpToolApprovalsSchema = z.record(z.string().min(1), z.enum(["allow", "ask", "deny"]));
export type McpToolApprovals = z.infer<typeof mcpToolApprovalsSchema>;
export type McpToolApproval = McpToolApprovals[string];

const mcpServerPolicySchema = z.object({
  defaultToolsApprovalMode: z.enum(["auto", "prompt", "writes", "approve"]).optional(),
  supportsParallelToolCalls: z.boolean().optional(),
  required: z.boolean().optional(),
  startupReadiness: z.enum(["connection", "catalog"]).optional(),
});
export const mcpServerPolicyFields = mcpServerPolicySchema.shape;
export type McpServerPolicy = z.infer<typeof mcpServerPolicySchema>;

const mcpEnvName = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/);
const mcpCredentialReferencesSchema = z.object({
  bearerTokenEnvVar: mcpEnvName.optional(),
  envHttpHeaders: z
    .record(z.string().regex(/^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$/), mcpEnvName)
    .optional(),
});
export const mcpCredentialReferenceFields = mcpCredentialReferencesSchema.shape;
export type McpCredentialReferences = z.infer<typeof mcpCredentialReferencesSchema>;

export function readMcpServerPolicy(
  config: { [K in keyof McpServerPolicy]?: unknown },
  allowGrants: boolean,
): McpServerPolicy {
  const { defaultToolsApprovalMode, required, startupReadiness, supportsParallelToolCalls } =
    mcpServerPolicyFields;
  const approval = defaultToolsApprovalMode.safeParse(config.defaultToolsApprovalMode).data;
  const ready = startupReadiness.safeParse(config.startupReadiness).data;
  const mustConnect = required.safeParse(config.required).data;
  const parallel = supportsParallelToolCalls.safeParse(config.supportsParallelToolCalls).data;
  return {
    ...(approval !== undefined
      ? {
          defaultToolsApprovalMode:
            !allowGrants && (approval === "approve" || approval === "writes") ? "prompt" : approval,
        }
      : {}),
    ...(ready !== undefined ? { startupReadiness: ready } : {}),
    ...(mustConnect !== undefined ? { required: mustConnect } : {}),
    ...(parallel !== undefined ? { supportsParallelToolCalls: parallel } : {}),
  };
}

export function readMcpCredentialReferences(
  config: Record<string, unknown>,
  allowReferences: boolean,
): McpCredentialReferences {
  if (!allowReferences) return {};
  const { bearerTokenEnvVar, envHttpHeaders } = mcpCredentialReferenceFields;
  const token = bearerTokenEnvVar.safeParse(config.bearerTokenEnvVar).data;
  const headers = envHttpHeaders.safeParse(config.envHttpHeaders).data;
  return {
    ...(token !== undefined ? { bearerTokenEnvVar: token } : {}),
    ...(headers !== undefined ? { envHttpHeaders: headers } : {}),
  };
}

export function readMcpToolApprovals(value: unknown, allowGrants: boolean): McpToolApprovals {
  const parsed = mcpToolApprovalsSchema.safeParse(value);
  return parsed.success
    ? Object.fromEntries(
        Object.entries(parsed.data).filter(([, decision]) => allowGrants || decision !== "allow"),
      )
    : {};
}
