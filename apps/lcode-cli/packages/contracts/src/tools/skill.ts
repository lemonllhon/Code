// ============================================================
// Skill Tool - load reusable local instructions on demand
// ============================================================

import { z } from "zod";
import type { ToolCallId, TraceId } from "../interfaces/shared.js";
import { toToolJsonSchema } from "./json-schema.js";

const name = z.string().trim().min(1);
const args = z.string().optional();
const query = z.string().trim().min(1).max(160);
const offset = z.number().int().nonnegative().safe();

// Provider 需要顶层 object。运行时分支严格互斥，防止搜索参数误被当作加载请求。
const SkillCurrentInputSchema = z
  .object({
    skill: name.optional().describe("Exact name to load, e.g. plugin:skill"),
    args: args.describe("Optional load arguments"),
    query: query.optional().describe("Search keywords instead of a skill name"),
    offset: offset.optional().describe("Next search offset"),
  })
  .strict();

const load = z.object({ skill: name, args }).strict();
const search = z.object({ query, offset: offset.optional() }).strict();
const legacy = z
  .object({ name, args })
  .strict()
  .transform(({ name, args }) => ({ skill: name, args }));
export const SkillInputSchema = z.union([load, search, legacy]);

export type SkillInput = z.infer<typeof load> | z.infer<typeof search>;
export type SkillRuntimeInput = z.infer<typeof SkillInputSchema>;
export const SkillInputJsonSchema = toToolJsonSchema(SkillCurrentInputSchema);

export interface SkillStructuredOutput {
  name: string;
  content: string;
  baseDirectory: string;
  truncated: boolean;
}

export type SkillOutput = string | SkillStructuredOutput;

export const SkillStructuredOutputSchema = z
  .object({
    name: z.string(),
    content: z.string(),
    baseDirectory: z.string(),
    truncated: z.boolean(),
  })
  .strict();

export const SkillOutputSchema = z.union([z.string(), SkillStructuredOutputSchema]);

export const SkillOutputJsonSchema = toToolJsonSchema(SkillOutputSchema);

export interface SkillToolCall {
  id: ToolCallId;
  name: "Skill";
  input: SkillInput;
  traceId: TraceId;
  startedAt: Date;
}

export interface SkillToolResult {
  toolCallId: ToolCallId;
  output: SkillOutput;
  traceId: TraceId;
  durationMs: number;
}
