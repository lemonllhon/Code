// ============================================================
// Skill Tool Handler
// ============================================================

import {
  CoreErrorType,
  SkillInputJsonSchema,
  SkillInputSchema,
  SkillOutputJsonSchema,
  SkillOutputSchema,
  createCoreError,
} from "@lcode/contracts";
import { searchOnDemandSkills } from "./skill-search.js";
import type { ToolEntry, ToolHandler } from "../types.js";

const MAX_SKILL_BYTES = 100_000;

const skillHandler: ToolHandler = async (input, context) => {
  const request = SkillInputSchema.parse(input);
  const skillPort = context.skillPort;

  if (!skillPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "SkillPort is not configured for Skill tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Skill",
        },
        recoverable: false,
      },
    );
  }

  const scope = {
    workingDirectory: context.workingDirectory,
    trace: {
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
    },
  };
  const options = { signal: context.abortSignal };
  if ("query" in request) {
    const { skills } = await skillPort.discoverSkills(
      { ...scope, includeSearchCategories: true, categoryWorkspacePath: context.workspaceRoot },
      options,
    );
    context.abortSignal?.throwIfAborted();
    return searchOnDemandSkills(skills, request.query, request.offset);
  }
  const loaded = await skillPort.loadSkill(
    { ...scope, name: request.skill, maxBytes: MAX_SKILL_BYTES },
    options,
  );

  context.recordSkillTelemetryMetadata?.({
    ...(loaded.metadata.qualifiedName ? { qualifiedName: loaded.metadata.qualifiedName } : {}),
    ...(loaded.metadata.pluginId ? { pluginId: loaded.metadata.pluginId } : {}),
    source: loaded.metadata.source,
  });

  return [
    `<skill_content name="${loaded.metadata.name}">`,
    `# Skill: ${loaded.metadata.name}`,
    "",
    expandSkillContextVariables(loaded.content, loaded.baseDirectory),
    "",
    `Base directory for this skill: ${loaded.baseDirectory}`,
    "Relative paths in this skill are relative to this base directory.",
    loaded.truncated ? "[Skill content truncated]" : "",
    "</skill_content>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
};

function expandSkillContextVariables(content: string, baseDirectory: string): string {
  // 只有 Skill 工具加载后才有明确的当前 skill 目录，因此变量替换限定在这里完成。
  return content.replace(/\$\{(CLAUDE_SKILL_DIR|LCODE_SKILL_DIR)\}/gu, baseDirectory);
}

export const skillToolEntry: ToolEntry = {
  capability: "Search on-demand skills or load instructions by name",
  metadata: {
    name: "Skill",
    description: `Search or load skills before the applicable operation. Brief progress may come first.
- For specialized tasks without a listed match, search with query (short task or category keywords). Results are candidates, not instructions. Use nextOffset as offset for more.
- Load a relevant result, listed skill or explicit user reference with skill (exact name, no slash). Never guess. Search does not load.
- Explicit instructions and prerequisites come first. Batch independent loads. Load stage-specific skills as needed, including test design before testing and browser/desktop guides before use, not during initial discovery.
- Reuse loaded skills including <command-name>. Mention use only after loading. /help and /clear are commands.`,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30000,
    maxOutputBytes: MAX_SKILL_BYTES,
    sideEffectScope: "session",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: skillHandler,
  inputSchema: SkillInputJsonSchema,
  outputSchema: SkillOutputJsonSchema,
  runtimeInputSchema: SkillInputSchema,
  runtimeOutputSchema: SkillOutputSchema,
  permission: {
    permission: "skill",
    reason: "Skill searches local metadata or loads instructions",
    riskLevel: "low",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_SKILL_BYTES,
    maxModelBytes: MAX_SKILL_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: MAX_SKILL_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: 30000,
    maxMs: 30000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "Skill loading was cancelled before content was returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
