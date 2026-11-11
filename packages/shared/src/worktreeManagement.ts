import { z } from "zod";

export const worktreeManagementSettingsSchema = z
  .object({
    autoDeleteEnabled: z.boolean(),
    retainedCount: z.number().int().min(1).max(1000),
    rootLocation: z.enum(["default", "custom", "project"]),
    rootDirectory: z.string().trim().max(4096),
    nameLanguage: z.enum(["zh", "en"]).optional(),
  })
  .strict();
export type WorktreeManagementSettings = z.infer<typeof worktreeManagementSettingsSchema>;
export const DEFAULT_WORKTREE_MANAGEMENT_SETTINGS: WorktreeManagementSettings = {
  autoDeleteEnabled: true,
  retainedCount: 10,
  rootLocation: "default",
  rootDirectory: "",
  nameLanguage: "zh",
};
export interface WorktreeCleanupResult {
  archivedIds: string[];
  skipped: { bindingId: string; reason: string }[];
}
export interface WorktreeCleanupRequest {
  scope?: { workspacePath: string; workspaceIdentity?: string };
  planToken?: string;
}
export interface WorktreeCleanupPlan {
  token: string;
  candidates: { id: string; displayName: string; workspacePath: string }[];
  skipped: { bindingId: string; reason: string }[];
}
