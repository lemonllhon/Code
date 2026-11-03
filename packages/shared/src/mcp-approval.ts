import { z } from "zod";

export const mcpToolApprovalsSchema = z.record(z.string().min(1), z.enum(["allow", "ask", "deny"]));
export type McpToolApprovals = z.infer<typeof mcpToolApprovalsSchema>;
export type McpToolApproval = McpToolApprovals[string];

export function readMcpToolApprovals(value: unknown, allowGrants: boolean): McpToolApprovals {
  const parsed = mcpToolApprovalsSchema.safeParse(value);
  return parsed.success
    ? Object.fromEntries(
        Object.entries(parsed.data).filter(([, decision]) => allowGrants || decision !== "allow"),
      )
    : {};
}
