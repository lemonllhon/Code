import { z } from "zod";
import {
  lcodeProjectPromptConfigInputSchema,
  lcodeProjectPromptConfigResultSchema,
  type LCodeProjectPromptConfigInput,
  type LCodeProjectPromptConfigResult,
} from "@lcode/shared";
import type { ToolEntry } from "../types.js";

const RESULT_BYTES = 64_000;
const TIMEOUT_MS = 30_000;
export type ProjectPromptConfigPort = (
  input: LCodeProjectPromptConfigInput,
  signal: AbortSignal,
  traceId: string,
) => Promise<LCodeProjectPromptConfigResult>;

export function createManagePromptConfigTool(port: ProjectPromptConfigPort): ToolEntry {
  return {
    capability: "Inspect or update the current session's Host-managed prompt configuration",
    metadata: {
      name: "ManagePromptConfig",
      description:
        "Inspect Host configuration, optionally for one target. Inspect that target before applying an explicitly requested change. Pass its exact revision as expectedRevision and only the selected changes. Re-inspect after saving or on conflict. Use file tools for member AGENTS.md.",
      modelInstructions: [
        "Use the target's own revision from inspect. For prompt: create with {title, content, folders?, scope?: 'project' | 'shared'}, update with {id, content?, title?, folders?, scope?}, archive with {id, archive: true}, delete a version with {id, deleteVersion}, or manage groups with {groupAction: 'save', name, previousFolders?, scope?, defaultPromptId?} / {groupAction: 'delete', folders, scope?}.",
        "For personalRule, use {content}. For combinationRule, check snapshot.supported first (single-directory projects do not support collaboration rules) and pass {content, memberIds} from the inspected project.",
        "For projectSettings use {autoApply: boolean} or {fallback: {kind: 'none' | 'prompt' | 'group', ...}}. A prompt fallback takes promptId. A group fallback takes folders and scope ('project' or 'shared').",
        "For binding, check currentModel and availableModels in the inspected binding snapshot and use {id?, promptId, title, selection: {providerId, modelId}, version: number | null, makeDefault: boolean}, or {id, remove: true}. Use inspected IDs. On a version conflict, inspect again before proposing a retry.",
      ],
      readOnly: false,
      concurrentSafe: false,
      destructive: false,
      needsApproval: true,
      riskLevel: "medium",
      sideEffectScope: "system",
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: RESULT_BYTES,
    },
    inputSchema: z.toJSONSchema(lcodeProjectPromptConfigInputSchema),
    runtimeInputSchema: lcodeProjectPromptConfigInputSchema,
    outputSchema: z.toJSONSchema(lcodeProjectPromptConfigResultSchema),
    runtimeOutputSchema: lcodeProjectPromptConfigResultSchema,
    permission: {
      permission: "projectPromptConfig.apply",
      reason: "Change persistent Host prompt configuration",
      riskLevel: "medium",
      sideEffectScope: "system",
      needsApproval: true,
      patternSources: ["toolName", "input"],
      alwaysAllowPatternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resolvePermissionCapability: (input) => {
      const parsed = lcodeProjectPromptConfigInputSchema.safeParse(input);
      if (!parsed.success || parsed.data.action !== "inspect") return undefined;
      return {
        readOnly: true,
        concurrentSafe: true,
        needsApproval: false,
        sideEffectScope: "none",
        riskLevel: "low",
        permission: {
          permission: "projectPromptConfig.inspect",
          reason: "Read current configuration and revision",
          sideEffectScope: "none",
          riskLevel: "low",
          needsApproval: false,
        },
      };
    },
    handler: async (input, context) => {
      const command = lcodeProjectPromptConfigInputSchema.parse(input);
      if (context.automationTurn || context.automationId || context.runtimeScope === "subagent")
        throw new Error("ManagePromptConfig requires an interactive project session.");
      context.abortSignal.throwIfAborted();
      return port(command, context.abortSignal, context.traceId);
    },
    resultBudget: {
      maxInlineBytes: RESULT_BYTES,
      maxModelBytes: RESULT_BYTES,
      strategy: "artifact",
      artifact: { enabled: true, retention: "session" },
    },
    timeout: { defaultMs: TIMEOUT_MS, maxMs: TIMEOUT_MS, allowCallOverride: false },
    cancellation: {
      supported: true,
      cleanup: "bestEffort",
      userVisibleMessage:
        "Prompt configuration request cancelled. Inspect the target to verify its current revision.",
    },
    trace: {
      required: true,
      propagateToAdapters: true,
      recordInput: "summary",
      recordOutput: "summary",
    },
  };
}
