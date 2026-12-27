import { z } from "zod";
import { workflowImageAttachmentRefSchema } from "./attachment-ref.js";

export const WORKFLOW_QUESTION_ANSWER_MAX_LENGTH = 8192;
export const WORKFLOW_QUESTION_REJECTED_FAULT_PREFIX =
  "fault.command.workflowQuestionRejected." as const;

const workflowQuestionIdSchema = z.string().min(1).max(128).regex(/\S/u);
const workflowAskRevision = {
  runId: z.string().min(1),
  siteId: z.string().min(1),
  ordinal: z.number().int().positive(),
  supplement: z.string().trim().min(1).max(32_768).optional(),
  attachments: z.array(workflowImageAttachmentRefSchema).max(8).optional(),
};

export const workflowAskPayloadSchemas = {
  resolveWorkflowQuestion: z
    .object({
      runId: workflowQuestionIdSchema,
      qid: workflowQuestionIdSchema,
      // 仅拒绝全空白回答，缩进和换行作为工具结果原样交给提问者。
      answer: z.string().min(1).max(WORKFLOW_QUESTION_ANSWER_MAX_LENGTH).regex(/\S/u),
    })
    .strict(),
  controlWorkflowAsk: z
    .object({
      ...workflowAskRevision,
      attempt: z.number().int().positive(),
      action: z.enum(["stop", "retry"]),
    })
    .strict(),
  reviseWorkflowAsk: z.object(workflowAskRevision).strict(),
};
