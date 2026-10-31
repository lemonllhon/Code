import { z } from "zod";

export const SESSION_IMPORT_PROVIDERS = ["claude", "codex", "chatgpt"] as const;
export const SESSION_IMPORT_MAX_FILE_BYTES = 32 * 1024 * 1024;
export const sessionImportSourceSchema = z
  .object({
    provider: z.enum(SESSION_IMPORT_PROVIDERS).default("claude"),
    workspacePath: z.string().trim().min(1).optional(),
    workspaceIdentity: z.string().trim().min(1).optional(),
    chatgptJson: z.string().max(SESSION_IMPORT_MAX_FILE_BYTES).optional(),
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
