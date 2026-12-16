// ============================================================
// Agent Tool - Subagent orchestration tool
// ============================================================
// 支持基于配置的子代理和异步启动。

import { z } from "zod";
import type { ToolCallId, TraceId } from "../interfaces/shared.js";
import type { ModelUsage } from "../model/index.js";
import { toToolJsonSchema } from "./json-schema.js";

export const AgentType = {
  GeneralPurpose: "general-purpose",
  Explore: "Explore",
} as const;

export type AgentType = string;
const MAX_INVESTIGATION_DECLARED_CHARACTERS = 6000;

export const AgentInputSchema = z.object({
  investigation: z
    .object({
      remainingQuestion: z.string().min(1).max(1500),
      knownFacts: z.array(z.string().max(500)).max(8).optional(),
      excludePaths: z.array(z.string().max(1000)).max(12).optional(),
      searches: z
        .array(z.string().max(500))
        .max(6)
        .optional()
        .describe("Parent-declared search summaries, not runtime-verified facts."),
      evidence: z
        .array(
          z
            .object({
              file_path: z.string().min(1).max(2000),
              projectMemberId: z.string().min(1).max(200).optional(),
              offset: z.number().int().positive().optional(),
              limit: z.number().int().positive().optional(),
              revisionId: z.string().max(500).optional(),
            })
            .strict(),
        )
        .max(8)
        .optional(),
    })
    .strict()
    .refine((value) => {
      const characters =
        value.remainingQuestion.length +
        [
          ...(value.knownFacts ?? []),
          ...(value.excludePaths ?? []),
          ...(value.searches ?? []),
        ].reduce((sum, text) => sum + text.length, 0) +
        (value.evidence ?? []).reduce(
          (sum, ref) =>
            sum +
            ref.file_path.length +
            (ref.revisionId?.length ?? 0) +
            (ref.projectMemberId?.length ?? 0),
          0,
        );
      return characters <= MAX_INVESTIGATION_DECLARED_CHARACTERS;
    }, "Investigation declarations exceed 6000 characters")
    .optional()
    .describe(
      "Bounded handoff for a remaining question. Evidence must reference ranges already read by this parent. Does not grant child read/edit permission.",
    ),
  description: z.string().describe("A short (3-5 word) description of the task"),
  prompt: z.string().describe("The task for the agent to perform"),
  complexity: z
    .enum(["low", "medium", "high"])
    .optional()
    .describe(
      "Task complexity for model plans: low for routine lookup, medium for implementation, high for complex reasoning. Omit for role defaults.",
    ),
  subagent_type: z
    .string()
    .optional()
    .describe("The type of specialized agent to use for this task"),
  // subagent 模型由 Settings / Markdown profile 统一决定；若把调用级
  // model 暴露给父模型，历史 tool call 会持续生成旧 override 并覆盖当前配置。
  run_in_background: z
    .boolean()
    .optional()
    .describe(
      "Set to true to run this agent in the background. End your turn when independent work is done; a completion notification will deliver its result. Do not poll it with TaskOutput.",
    ),
  fork_context: z
    .boolean()
    .optional()
    .describe(
      "Set to true when prior completed turns in this session already hold substantial codebase context that the subagent needs. Only when the selected model and options match, reuses tool schemas, and completed-turn message prefix for KV-cache sharing while enforcing read-only or writable_paths isolation at execution time.",
    ),
  writable_paths: z
    .array(z.string().min(1).max(1000))
    .max(16)
    .optional()
    .describe(
      "Optional exclusive write scope (file or directory paths) for concurrent writable subagents. Overlaps with active subagents are rejected fail-fast, and out-of-scope file edits are blocked. Built-in tester defaults to verification without file editing. To author tests, list individual test files, not directories.",
    ),
});

export type AgentInput = z.infer<typeof AgentInputSchema>;

export const AgentInputJsonSchema = toToolJsonSchema(AgentInputSchema);

export interface AgentTextContentBlock {
  type: "text";
  text: string;
}

export interface AgentObservedFile {
  file_path: string;
  offset?: number;
  limit?: number;
  revisionId?: string;
  modified?: boolean;
}

export interface AgentCompletedOutput {
  status: "completed";
  agentId: string;
  agentType: AgentType;
  description: string;
  prompt: string;
  content: AgentTextContentBlock[];
  totalToolUseCount: number;
  totalDurationMs: number;
  totalTokens?: number;
  usage?: ModelUsage;
  observedFiles?: AgentObservedFile[];
}

export interface AgentBackgroundedOutput {
  status: "async_launched";
  isAsync: true;
  agentId: string;
  agentType: AgentType;
  description: string;
  prompt: string;
  childSessionId: string;
  backgroundTaskId: string;
  outputFile: string;
  canReadOutputFile: boolean;
}

export type AgentOutput = AgentCompletedOutput | AgentBackgroundedOutput;

export const AgentTextContentBlockSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
  })
  .strict();

export const AgentObservedFileSchema = z
  .object({
    file_path: z.string().min(1),
    offset: z.number().int().positive().optional(),
    limit: z.number().int().positive().optional(),
    revisionId: z.string().optional(),
    modified: z.boolean().optional(),
  })
  .strict();

export const AgentCompletedOutputSchema = z
  .object({
    status: z.literal("completed"),
    agentId: z.string(),
    agentType: z.string(),
    description: z.string(),
    prompt: z.string(),
    content: z.array(AgentTextContentBlockSchema),
    totalToolUseCount: z.number().int().nonnegative(),
    totalDurationMs: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative().optional(),
    usage: z.record(z.unknown()).optional(),
    observedFiles: z.array(AgentObservedFileSchema).max(12).optional(),
  })
  .strict();

export const AgentBackgroundedOutputSchema = z
  .object({
    status: z.literal("async_launched"),
    isAsync: z.literal(true),
    agentId: z.string(),
    agentType: z.string(),
    description: z.string(),
    prompt: z.string(),
    childSessionId: z.string(),
    backgroundTaskId: z.string(),
    outputFile: z.string(),
    canReadOutputFile: z.boolean(),
  })
  .strict();

export const AgentOutputSchema = z.union([
  AgentCompletedOutputSchema,
  AgentBackgroundedOutputSchema,
]);

export const AgentOutputJsonSchema = toToolJsonSchema(AgentOutputSchema);

export interface AgentToolCall {
  id: ToolCallId;
  name: "Agent";
  input: AgentInput;
  traceId: TraceId;
  startedAt: Date;
}

export interface AgentToolResult {
  toolCallId: ToolCallId;
  output: AgentOutput;
  traceId: TraceId;
  durationMs: number;
}

export const AgentErrorCode = {
  SUBAGENT_UNAVAILABLE: "agent_subagent_unavailable",
  BACKGROUND_UNAVAILABLE: "agent_background_unavailable",
  UNKNOWN_AGENT_TYPE: "agent_unknown_type",
  CHILD_RUNTIME_FAILED: "agent_child_runtime_failed",
  WRITE_SCOPE_CONFLICT: "agent_write_scope_conflict",
} as const;

export type AgentErrorCode = (typeof AgentErrorCode)[keyof typeof AgentErrorCode];
