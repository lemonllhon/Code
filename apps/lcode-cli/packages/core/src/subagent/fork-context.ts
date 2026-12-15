// ============================================================
// Forked Subagent KV-Cache Prefix Snapshot & Admission Guards
// ============================================================
// 唯一负责截取父会话截至上一闭合轮次末尾的前缀快照（tools + system + messages），
// 并将只读约束、writable_paths 写范围与禁递归拦截下沉到子代理执行准入层，
// 保证并发 fork_context 子代理 100% 字节级复用父会话 KV-Cache 前缀。

import {
  CoreErrorType,
  createCoreError,
  type ContextSourceSnapshot,
  type CoreError,
  type Model,
  type ModelToolContract,
  type ToolOperationAdmissionPort,
} from "@lcode/contracts";
import type { PromptRunInstruction } from "@lcode/shared";
import type { ContextBuildResult } from "../context/types.js";
import {
  cloneRuntimeMessageEntry,
  countContextPrefixMessages,
  type RuntimeMessageEntry,
} from "../agent/message-history.js";
import { nativeModelScope } from "../runtime/methods/compact-native-context.js";
import { filterTurnRecallOverlayEntries } from "../runtime/methods/turn-loop-state.js";
import { isSubagentDispatchToolName } from "../tool/compat.js";
import { normalizeToolNameAlias } from "../tool/tool-visibility.js";
import {
  formatWritableScopePromptSection,
  wrapToolOperationAdmissionWithReadOnlyGuard,
  wrapToolOperationAdmissionWithWriteScope,
} from "./write-scope.js";

export interface ForkedParentContextSnapshot {
  readonly prefixEntries: readonly RuntimeMessageEntry[];
  readonly tools: readonly ModelToolContract[];
  readonly contextBuildResult?: ContextBuildResult;
  readonly contextSourceSnapshot?: ContextSourceSnapshot;
  readonly promptInstruction?: PromptRunInstruction | null;
  readonly effectiveReadOnly: boolean;
  readonly allowedChildTools: ReadonlySet<string>;
}

/**
 * 查找父会话历史中最后一个已完整闭合轮次的末尾下标（无未闭合 toolCalls 的 assistant 消息）。
 * 若父会话尚无任何已完成轮次，返回 -1 以触发无损回退到常规 SubagentContextBuilder。
 */
export function findLastCompletedTurnEndIndex(entries: readonly RuntimeMessageEntry[]): number {
  const contextPrefixLen = countContextPrefixMessages(entries);
  for (let index = entries.length - 1; index >= contextPrefixLen; index--) {
    const entry = entries[index];
    if (!entry || entry.kind === "attachment") continue;
    if (
      entry.message.role === "assistant" &&
      (!entry.message.toolCalls || entry.message.toolCalls.length === 0)
    ) {
      return index;
    }
  }
  return -1;
}

export function captureForkedParentContextSnapshot(input: {
  entries: readonly RuntimeMessageEntry[];
  parentModel: Model;
  latestMainRequestTools?: {
    modelKey: string;
    tools: readonly ModelToolContract[];
    promptInstruction?: PromptRunInstruction | null;
  };
  fallbackTools: readonly ModelToolContract[];
  contextBuildResult?: ContextBuildResult;
  contextSourceSnapshot?: ContextSourceSnapshot;
  effectiveReadOnly: boolean;
  childToolAllowlist: readonly string[];
}): ForkedParentContextSnapshot | undefined {
  const endIndex = findLastCompletedTurnEndIndex(input.entries);
  if (endIndex < 0) {
    return undefined;
  }

  const sliced = filterTurnRecallOverlayEntries(input.entries.slice(0, endIndex + 1));
  const prefixEntries = sliced.map(cloneRuntimeMessageEntry);
  const matchingMainTools =
    input.latestMainRequestTools?.modelKey === nativeModelScope(input.parentModel)
      ? input.latestMainRequestTools.tools
      : undefined;
  const sourceTools = matchingMainTools ?? input.fallbackTools;
  const tools = sourceTools.map((tool) => structuredClone(tool));
  const allowedChildTools = new Set(
    input.childToolAllowlist.map((toolName) => normalizeToolNameAlias(toolName)),
  );

  return {
    prefixEntries,
    tools,
    ...(input.contextBuildResult ? { contextBuildResult: input.contextBuildResult } : {}),
    ...(input.contextSourceSnapshot ? { contextSourceSnapshot: input.contextSourceSnapshot } : {}),
    promptInstruction: input.latestMainRequestTools?.promptInstruction ?? null,
    effectiveReadOnly: input.effectiveReadOnly,
    allowedChildTools,
  };
}

export function resolveForkedChildBlockedToolError(
  toolName: string,
  snapshot: ForkedParentContextSnapshot,
  agentId: string,
): CoreError | undefined {
  const canonical = normalizeToolNameAlias(toolName);
  if (snapshot.allowedChildTools.has(canonical)) {
    return undefined;
  }

  const retainedInWireSchema = snapshot.tools.some(
    (tool) => normalizeToolNameAlias(tool.name) === canonical,
  );
  const isOrchestrationTool =
    isSubagentDispatchToolName(canonical) ||
    canonical === "SendMessage" ||
    canonical === "CreateWorkflow" ||
    canonical === "AmendWorkflow" ||
    canonical === "ResumeWorkflowRun";

  if (!retainedInWireSchema && !isOrchestrationTool) {
    return undefined;
  }

  if (isOrchestrationTool) {
    return createCoreError(
      CoreErrorType.PermissionDenied,
      `Tool "${canonical}" is blocked inside forked subagent ${agentId} (schema retained only for parent KV-cache reuse). Complete your assigned task directly without nested subagent or workflow delegation.`,
      {
        context: { agentId, reason: "fork_recursion_blocked", toolName: canonical },
        recoverable: true,
      },
    );
  }

  if (snapshot.effectiveReadOnly) {
    return createCoreError(
      CoreErrorType.PermissionDenied,
      `Tool "${canonical}" is blocked in read-only forked subagent ${agentId} (schema retained only for parent KV-cache reuse). Do not modify files; report needed edits to the parent coordinator.`,
      {
        context: { agentId, reason: "fork_readonly_blocked", toolName: canonical },
        recoverable: true,
      },
    );
  }

  return createCoreError(
    CoreErrorType.PermissionDenied,
    `Tool "${canonical}" is not permitted for forked subagent ${agentId} (schema retained only for parent KV-cache reuse).`,
    {
      context: { agentId, reason: "fork_tool_disallowed", toolName: canonical },
      recoverable: true,
    },
  );
}

export function wrapToolOperationAdmissionForForkedChild(
  parentAdmission: ToolOperationAdmissionPort | undefined,
  options: {
    agentId: string;
    snapshot: ForkedParentContextSnapshot;
    writablePaths?: readonly string[];
    exactFiles?: boolean;
    workspaceRoot: string;
  },
): ToolOperationAdmissionPort {
  const scopedBase =
    !options.snapshot.effectiveReadOnly && options.writablePaths
      ? wrapToolOperationAdmissionWithWriteScope(parentAdmission, {
          agentId: options.agentId,
          writablePaths: options.writablePaths,
          exactFiles: options.exactFiles === true,
          workspaceRoot: options.workspaceRoot,
        })
      : parentAdmission;
  const guardedBase = options.snapshot.effectiveReadOnly
    ? wrapToolOperationAdmissionWithReadOnlyGuard(scopedBase, {
        agentId: options.agentId,
        scopeLabel: "read-only forked subagent",
        reasonPrefix: "fork_readonly",
      })
    : scopedBase;

  return {
    async acquire(input) {
      const blockedError = resolveForkedChildBlockedToolError(
        input.toolName,
        options.snapshot,
        options.agentId,
      );
      if (blockedError) {
        throw blockedError;
      }

      if (!guardedBase) return () => {};
      return guardedBase.acquire(input);
    },
  };
}

export function buildForkedSubagentDelegationPrompt(options: {
  agentType: string;
  prompt: string;
  effectiveReadOnly: boolean;
  writablePaths?: readonly string[];
  agentGuidance?: string;
}): string {
  const lines: string[] = [
    `<forked_subagent_task agent_type="${options.agentType}">`,
    "You are a forked subagent branching from the parent session's completed turns above so you can reuse its context prefix.",
    "- Focus exclusively on the Assigned Task below; do NOT continue unrelated parent conversation goals. Your final response returns only to the parent coordinator.",
    "- Nested delegation tools (Agent, SendMessage, CreateWorkflow) are disabled at execution time even though they appear in the shared tool schema.",
  ];

  if (options.effectiveReadOnly) {
    lines.push(
      "- READ-ONLY EXECUTION MODE: All file-modifying tools (Edit, Write, ApplyPatch, NotebookEdit) and any non-read-only Bash commands are strictly blocked at execution time. Inspect and report findings with exact `file_path:line` anchors.",
    );
  } else {
    const scopeSection = formatWritableScopePromptSection(options.writablePaths);
    if (scopeSection) {
      lines.push("", scopeSection);
    }
  }

  if (options.agentGuidance && options.agentGuidance.trim().length > 0) {
    lines.push("", "## Role Guidance", options.agentGuidance.trim());
  }

  lines.push("", "## Assigned Task", options.prompt, "</forked_subagent_task>");
  return lines.join("\n");
}
