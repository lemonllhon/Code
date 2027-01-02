import { z } from "zod";

export const worktreeHealthKindSchema = z.enum([
  "missing",
  "branch-changed",
  "ownership-changed",
  "unavailable",
]);
const prefix = "guard.worktreeBinding.";

// 单树故障不能复用工作集恢复或原目录检出的错误码，否则 UI 会提供作用于其他目录的操作。
export const worktreeBindingFaultSchema = z.strictObject({
  reasonCode: z.templateLiteral([prefix, worktreeHealthKindSchema]),
  message: z.string().trim().min(1).max(4096),
});

export function createWorktreeBindingFault(health: {
  kind: z.infer<typeof worktreeHealthKindSchema>;
  message: string;
}) {
  return worktreeBindingFaultSchema.parse({
    reasonCode: `${prefix}${health.kind}`,
    message: health.message.trim().slice(0, 4096) || "Project worktree binding is no longer ready",
  });
}

export function resolveWorktreeBindingHealthKind(code: string | undefined) {
  return worktreeHealthKindSchema.options.find((kind) => code === `${prefix}${kind}`);
}
