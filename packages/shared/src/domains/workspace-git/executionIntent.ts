import { z } from "zod";
import { worktreePreparationRepairSchema } from "./worktreeRecovery.js";
import { sessionExecutionModeSchema, runtimeEnvironmentPolicySchema } from "./worktreePolicy.js";
import { worktreeBranchNameSchema, worktreeBranchNamesSchema } from "./worktreeCreation.js";
const text = z.string().trim().min(1);
export const executionIntentSchema = z
  .object({
    mode: sessionExecutionModeSchema,
    /** additive；旧端缺省 = 不请求托管，不能把 inherit 解释成 managed。 */
    environmentPolicy: runtimeEnvironmentPolicySchema.optional(),
    preparationRepair: worktreePreparationRepairSchema.optional(),
    recoveryVersion: z.literal(1).optional(),
    taskName: z.string().max(256).optional(),
    existingBinding: z
      .object({ bindingId: text, bindingOwnerTaskId: text.optional() })
      .strict()
      .optional(),
    executionSetId: z
      .string()
      .regex(/^[a-f0-9]{32}$/)
      .optional(),
    collaboration: z.literal(true).optional(),
    baseRef: text.optional(),
    branchName: worktreeBranchNameSchema.optional(),
    branchNames: worktreeBranchNamesSchema.optional(),
    /** 仅未创建的协作工作集使用；按冻结成员 id 绑定，不能以第一库分支替代其它仓库。 */
    baseRefs: z
      .record(z.string().min(1).max(200), text)
      .refine((refs) => Object.keys(refs).length <= 20)
      .optional(),
    originWorkspacePath: text.optional(),
    originWorkspaceIdentity: text.optional(),
    projectId: text.optional(),
    setupCommands: z.array(text).optional(),
    copyIgnoredPaths: z.array(text).optional(),
    retrySetup: z.boolean().optional(),
  })
  .strict()
  .refine(
    (intent) =>
      !intent.preparationRepair ||
      (intent.mode === "worktree" &&
        !intent.existingBinding &&
        !intent.executionSetId &&
        !intent.collaboration),
    {
      message: "Preparation repair requires its own worktree-only admission",
      path: ["preparationRepair"],
    },
  )
  .refine((intent) => !intent.existingBinding || intent.mode === "worktree", {
    message: "Existing binding requires worktree execution mode",
    path: ["existingBinding"],
  })
  .refine(
    (intent) =>
      !intent.baseRefs ||
      (intent.collaboration === true &&
        intent.mode === "worktree" &&
        !intent.existingBinding &&
        !intent.executionSetId),
    {
      message: "Per-repository bases require a new collaboration execution set",
      path: ["baseRefs"],
    },
  )
  .refine(
    (intent) =>
      !intent.branchNames ||
      (intent.collaboration === true &&
        intent.mode === "worktree" &&
        !intent.existingBinding &&
        !intent.executionSetId &&
        !intent.branchName),
    {
      message: "Per-repository branch names require a new collaboration execution set",
      path: ["branchNames"],
    },
  )
  .refine(
    (intent) =>
      !intent.branchName ||
      (intent.mode === "worktree" &&
        !intent.collaboration &&
        !intent.existingBinding &&
        !intent.executionSetId),
    { message: "A branch name requires a new single-repository worktree", path: ["branchName"] },
  );
export type ExecutionIntent = z.infer<typeof executionIntentSchema>;
