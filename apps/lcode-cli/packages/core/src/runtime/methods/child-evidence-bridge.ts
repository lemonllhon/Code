import type {
  AgentObservedFile,
  CreateWorkflowInvestigationSeed,
  WorkflowSeedEvidence,
} from "@lcode/contracts";
import {
  normalizeAgentProfiles,
  type AgentProfile,
  type BuiltInSubagentModelSelectionOverrides,
} from "../../subagent/profile.js";
import { extractSubagentObservedFiles } from "../../subagent/evidence-summary.js";
import {
  buildWorkflowSeedEvidenceFromRuntime,
  findRegisteredAgentProfile,
} from "../../subagent/child-runtime-kernel.js";
import type { AgentRuntimeInternal } from "../internal.js";

/** 返回当前会话可用的全部已注册 AgentProfile（内置 Explore / general-purpose + 配置/插件定义）。 */
export function getSubagentProfiles(
  this: AgentRuntimeInternal,
  requiredProfile?: string,
): AgentProfile[] {
  const profiles = normalizeAgentProfiles(this.config.subagents?.profiles ?? [], {
    builtInModelSelectionOverrides: this.config.subagents?.builtInModelSelectionOverrides,
  });
  // 工作流的未知 profile 默认降级会绕开项目名单，限制项目须在模型解析和启动前拒绝。
  if (
    this.config.subagents?.teamRestricted &&
    requiredProfile?.trim() &&
    !findRegisteredAgentProfile(requiredProfile, profiles)
  ) {
    throw new Error("Agent profile unavailable in the selected project teams: " + requiredProfile);
  }
  return profiles;
}

/** 返回内置子代理模型覆盖表（供工作流 actor profile 解析共享）。 */
export function getBuiltInSubagentModelOverrides(
  this: AgentRuntimeInternal,
): BuiltInSubagentModelSelectionOverrides | undefined {
  return this.config.subagents?.builtInModelSelectionOverrides;
}

/** 返回工作流职责角色默认模型覆盖表。 */
export function getWorkflowRoleModelOverrides(
  this: AgentRuntimeInternal,
): import("@lcode/shared").WorkflowRoleModelSelectionOverrides | undefined {
  return this.config.subagents?.workflowRoleModelSelectionOverrides;
}

/**
 * 提取本 runtime 的有界只读文件观察摘要。
 * 普通子代理与动态工作流 actor 共用此单一路径，避免跨包访问私有 workspaceReadStates。
 */
export function extractObservedFiles(
  this: AgentRuntimeInternal,
  options?: { maxFiles?: number; workspaceRoot?: string },
): AgentObservedFile[] {
  return extractSubagentObservedFiles(
    this.workspaceReadStates.size > 0 ? this.workspaceReadStates.values() : this.readFileState,
    {
      ...(options?.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
      workspaceRoot: options?.workspaceRoot ?? this.workspaceRoot,
    },
  );
}

/**
 * 将子代理或动态工作流的只读观察结果回流到父 runtime 的 `subagentEvidenceIndex`。
 * 安全边界：绝不写入父 `readFileState`，不绕过父会话 Edit/Write 新鲜度校验。
 */
export function recordExternalObservedFiles(
  this: AgentRuntimeInternal,
  sourceId: string,
  workspaceIdentity: string | undefined,
  files: readonly AgentObservedFile[],
): void {
  if (files.length === 0) return;
  const resolvedWorkspaceKey =
    workspaceIdentity?.trim() ||
    this.config.workspaceIdentity?.trim() ||
    this.config.workspacePath ||
    this.workspaceRoot;
  this.subagentEvidenceIndex.record(sourceId, resolvedWorkspaceKey, files);
}

/**
 * 从父会话内存态 `readFileState` 与 `subagentEvidenceIndex` 构造工作流只读背景种子。
 * 不执行磁盘 I/O，不授予编辑新鲜度。
 */
export function buildWorkflowSeedEvidence(
  this: AgentRuntimeInternal,
  seed: CreateWorkflowInvestigationSeed,
): WorkflowSeedEvidence | undefined {
  return buildWorkflowSeedEvidenceFromRuntime({
    seed,
    readFileState: this.readFileState,
    subagentEvidenceIndex: this.subagentEvidenceIndex,
    workingDirectory: this.workingDirectory,
    workspaceRoot: this.workspaceRoot,
    workspaceIdentity: this.config.workspaceIdentity,
  });
}

export function installChildEvidenceBridgeMethods(target: { prototype: object }): void {
  Object.defineProperties(target.prototype, {
    getSubagentProfiles: { configurable: true, value: getSubagentProfiles, writable: true },
    getBuiltInSubagentModelOverrides: {
      configurable: true,
      value: getBuiltInSubagentModelOverrides,
      writable: true,
    },
    getWorkflowRoleModelOverrides: {
      configurable: true,
      value: getWorkflowRoleModelOverrides,
      writable: true,
    },
    extractObservedFiles: { configurable: true, value: extractObservedFiles, writable: true },
    recordExternalObservedFiles: {
      configurable: true,
      value: recordExternalObservedFiles,
      writable: true,
    },
    buildWorkflowSeedEvidence: {
      configurable: true,
      value: buildWorkflowSeedEvidence,
      writable: true,
    },
  });
}
