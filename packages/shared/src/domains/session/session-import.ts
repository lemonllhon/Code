import { z } from "zod";

export const SESSION_IMPORT_PROVIDERS = ["claude", "codex"] as const;
export const sessionImportSourceSchema = z
  .object({
    provider: z.enum(SESSION_IMPORT_PROVIDERS).default("claude"),
    workspacePath: z.string().trim().min(1).optional(),
    workspaceIdentity: z.string().trim().min(1).optional(),
    includeArchived: z.boolean().optional(),
  })
  .strict();
export const sessionImportScanSchema = sessionImportSourceSchema.extend({
  modifiedSince: z.number().finite().nonnegative().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export const sessionImportRequestSchema = sessionImportSourceSchema.extend({
  sessionIds: z.array(z.string().trim().min(1)).min(1),
});
export type SessionImportSource = z.input<typeof sessionImportSourceSchema>;
export type SessionImportScan = z.input<typeof sessionImportScanSchema>;
export type SessionImportRequest = z.input<typeof sessionImportRequestSchema>;
