import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const TOOL_SEARCH_NAME = "ToolSearch";
export const CAPABILITY_GROUPS = [
  "workflow",
  "automation",
  "prompt-config",
  "collaboration",
  "planning",
  "web",
  "video",
  "repl",
  "mcp",
] as const;
export const TOOL_SEARCH_DEFAULT_LIMIT = 4;
export const TOOL_SEARCH_MAX_LIMIT = 8;
export const TOOL_SEARCH_MAX_QUERY = 512;
export const TOOL_SEARCH_SUMMARY_LENGTH = 160;
// 展示条数与整组恢复引用分别限额；workflow 的十个成员不能被 limit=1 截断。
export const CAPABILITY_DISCOVERY_MAX_REFERENCES = 32;

export {
  capabilityExposureModeSchema as CapabilityExposureModeSchema,
  type CapabilityExposureMode,
} from "@lcode/shared";

export const ToolSearchInputSchema = z
  .object({
    query: z.string().trim().min(1).max(TOOL_SEARCH_MAX_QUERY),
    limit: z
      .number()
      .int()
      .min(1)
      .describe(
        `Result count (default ${TOOL_SEARCH_DEFAULT_LIMIT}, capped at ${TOOL_SEARCH_MAX_LIMIT}).`,
      )
      .optional(),
  })
  .strict();
export type ToolSearchInput = z.infer<typeof ToolSearchInputSchema>;
export const ToolSearchInputJsonSchema = toToolJsonSchema(ToolSearchInputSchema);

export const CapabilityReferenceSchema = z
  .object({
    name: z.string().min(1).max(128),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();
export const CapabilityDiscoveryHintSchema = z
  .object({
    version: z.literal(1),
    references: z.array(CapabilityReferenceSchema).max(CAPABILITY_DISCOVERY_MAX_REFERENCES),
  })
  .strict();
export type CapabilityDiscoveryHint = z.infer<typeof CapabilityDiscoveryHintSchema>;

export const ToolSearchOutputSchema = z
  .object({
    matches: z
      .array(
        z
          .object({
            name: z.string(),
            summary: z.string().max(TOOL_SEARCH_SUMMARY_LENGTH),
            group: z.enum(CAPABILITY_GROUPS),
            visible: z.boolean(),
          })
          .strict(),
      )
      .max(TOOL_SEARCH_MAX_LIMIT),
    message: z.string(),
  })
  .strict();
export type ToolSearchOutput = z.infer<typeof ToolSearchOutputSchema>;
export const ToolSearchOutputJsonSchema = toToolJsonSchema(ToolSearchOutputSchema);

/** Process-local request port. Search is not execution or authorization. */
export interface CapabilityDiscoveryPort {
  search(input: ToolSearchInput): { output: ToolSearchOutput; hint: CapabilityDiscoveryHint };
}
