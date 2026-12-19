import { z } from "zod";
import { modelSelectionSchema } from "../domains/providers/model-selection.js";

const identifier = z.string().trim().min(1).max(96);
const name = z.string().trim().min(1).max(256);
const maxTasks = 24;
const workflow = z
  .object({
    name: name.optional(),
    args: z.record(z.string(), z.unknown()).optional(),
    selection: modelSelectionSchema.optional(),
    actors: z
      .array(z.object({ name, selection: modelSelectionSchema }).strict())
      .max(maxTasks)
      .optional(),
  })
  .strict()
  .refine(
    (value) => new Set(value.actors?.map((a) => a.name)).size === (value.actors?.length ?? 0),
    "Duplicate workflow actor",
  );

export const orchestrationTaskSchema = z
  .object({
    id: identifier,
    kind: z.enum(["main", "agent", "workflow"]),
    task: z.string().trim().min(1).max(6000),
    role: name.optional(),
    selection: modelSelectionSchema.optional(),
    fallback: modelSelectionSchema.optional(),
    retries: z.number().int().min(0).max(5).optional(),
    workflow: workflow.optional(),
  })
  .strict()
  .refine(
    (t) =>
      t.kind === "agent"
        ? !t.workflow && (!t.fallback || !!t.selection)
        : !t.selection &&
          !t.role &&
          !t.fallback &&
          t.retries === undefined &&
          (t.kind === "workflow" || !t.workflow),
    "Configuration does not belong to the selected executor",
  );

export const taskOrchestrationSchema = z
  .object({
    mode: z.enum(["auto", "steps", "workflow"]),
    stages: z.array(z.array(orchestrationTaskSchema).min(1).max(maxTasks)).max(maxTasks),
  })
  .strict()
  .refine((plan) => {
    const tasks = plan.stages.flat();
    return (
      tasks.length <= maxTasks &&
      (plan.mode === "auto" || tasks.length > 0) &&
      (plan.mode !== "workflow" || (tasks.length === 1 && tasks[0]?.kind === "workflow")) &&
      new Set(tasks.map((t) => t.id)).size === tasks.length &&
      plan.stages.every((group) => group.filter((t) => t.kind === "main").length <= 1) &&
      JSON.stringify(plan).length <= 64000
    );
  }, "Invalid task count, scope, duplicate ID or oversized orchestration");
export type TaskOrchestration = z.infer<typeof taskOrchestrationSchema>;
export type OrchestrationTask = z.infer<typeof orchestrationTaskSchema>;

export const controlOrchestratedSubagentSchema = z
  .object({
    agentId: name,
    childSessionId: name,
    expectedAttempt: name,
    action: z.enum(["switch", "retry", "supplement", "stop"]),
    selection: modelSelectionSchema.optional(),
    message: z.string().trim().min(1).max(6000).optional(),
  })
  .strict()
  .refine((p) =>
    p.action === "switch"
      ? !!p.selection && !p.message
      : p.action === "supplement"
        ? !!p.message && !p.selection
        : p.action !== "stop" || (!p.message && !p.selection),
  );

/** Only a client-side draft import. The user must review and submit it separately. */
export function orchestrationProposal(text: string): TaskOrchestration | undefined {
  const block = /^```lcode-orchestration\s*\r?\n([\s\S]{1,64000}?)\r?\n```[ \t]*$/m.exec(text);
  if (!block) return;
  try {
    const result = taskOrchestrationSchema.safeParse(JSON.parse(block[1]!));
    if (result.success && result.data.stages.length) return result.data;
  } catch {
    // 流式文本未闭合或提案格式错误时保留原文，不能把它当成可导入任务。
    return undefined;
  }
  return undefined;
}

export const assignmentAttemptSchema = z
  .object({
    id: z.string().min(1),
    agentId: z.string().min(1),
    attempt: z.string().min(1),
  })
  .strict();

/** Check both the attachment's host and the final execution CLI before sending new optional fields. */
export function submissionCapabilities(type: string, raw: unknown) {
  const payload = raw as {
    planEnabled?: boolean;
    config?: { planEnabled?: boolean };
    promptInstruction?: unknown;
    orchestration?: unknown;
    firstInput?: { planEnabled?: boolean; promptInstruction?: unknown; orchestration?: unknown };
  };
  return {
    plan: Boolean(
      payload.planEnabled || payload.config?.planEnabled || payload.firstInput?.planEnabled,
    ),
    prompt: Boolean(
      payload.promptInstruction ||
      payload.firstInput?.promptInstruction ||
      type === "setExecutionPromptInstruction",
    ),
    orchestration: Boolean(
      payload.orchestration ||
      payload.firstInput?.orchestration ||
      type === "controlOrchestratedSubagent",
    ),
  };
}
