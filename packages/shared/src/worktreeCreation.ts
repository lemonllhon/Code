import { z } from "zod";

const text = z.string().trim().min(1).max(4096);
/** 显式新分支不能解释为起点或 Git 的 @{-1} 快捷引用；Host 创建时仍重验占用。 */
export const worktreeBranchNameSchema = text.refine(
  (name) =>
    name !== "HEAD" &&
    name !== "@" &&
    !name.startsWith("-") &&
    !Array.from(name).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) &&
    !/[~^:?*[\\]/.test(name) &&
    !name.includes("..") &&
    !name.includes("@{") &&
    !name.endsWith(".") &&
    name.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")),
  "Invalid new worktree branch name",
);
export const worktreeBranchNamesSchema = z
  .record(z.string().min(1).max(200), worktreeBranchNameSchema)
  .refine((names) => Object.keys(names).length <= 20);
export const worktreeCreationOptionsShape = {
  branchName: worktreeBranchNameSchema.optional(),
  rootDirectory: text.optional(),
  directoryName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(
      (v) =>
        !/[\\/]/.test(v) &&
        [...v].every((c) => c.charCodeAt(0) >= 32) &&
        v !== "." &&
        v !== ".." &&
        !/[. ]$/.test(v),
    )
    .optional(),
};
export const worktreeCreateRequestSchema = z
  .object({
    workspacePath: text,
    workspaceIdentity: text.optional(),
    requestId: text,
    recoveryVersion: z.literal(1).optional(),
    environmentPolicy: z.enum(["local", "managed"]).optional(),
    displayName: z.string().trim().min(1).max(120).optional(),
    baseRef: text.optional(),
    ...worktreeCreationOptionsShape,
    setupCommands: z.array(text.max(8192)).max(64).optional(),
    copyIgnoredPaths: z.array(text).max(100).optional(),
    copyWorkingChanges: z.boolean().optional(),
    retrySetup: z.boolean().optional(),
    cancel: z.boolean().optional(),
  })
  .strict()
  .refine(
    (p) => !p.copyWorkingChanges || !p.baseRef || p.baseRef === "HEAD",
    "Copying current files requires HEAD as the base",
  );
export type WorktreeCreateRequest = z.infer<typeof worktreeCreateRequestSchema>;
export const worktreeAttachRequestSchema = z
  .object({
    workspacePath: text,
    workspaceIdentity: text.optional(),
    requestId: text,
    checkoutPath: text,
    expectedBranch: text.optional(),
    displayName: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type WorktreeAttachRequest = z.infer<typeof worktreeAttachRequestSchema>;
export interface WorktreeCreationOptions {
  refs: { ref: string; label: string; kind: "branch" | "remote" | "tag" }[];
  externalWorktrees: { path: string; branch: string }[];
  defaultRoot: string;
}
