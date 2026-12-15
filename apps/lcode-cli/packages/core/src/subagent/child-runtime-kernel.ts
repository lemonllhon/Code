// ============================================================
// Shared ChildRuntimeKernel — unified policy & evidence helpers
// ============================================================
// 普通子智能体（subagent_child）与动态工作流子代理（workflow_child）共用同一套
// profile 解析、硬只读裁剪、writablePaths 写隔离与有界只读种子构造，消除双轨漂移。

import {
  WORKFLOW_SEED_MAX_EXCERPT_CHARS,
  WORKFLOW_SEED_MAX_FILES,
  WORKFLOW_SEED_MAX_SUMMARY_CHARS,
  WORKFLOW_SEED_MAX_TOTAL_CHARS,
  type CreateWorkflowInvestigationSeed,
  type Logger,
  type ModelSelection,
  type SkillPort,
  type ToolOperationAdmissionPort,
  type WorkflowSeedEvidence,
  type WorkflowSeedEvidenceFile,
} from "@lcode/contracts";
import {
  isStrictReadOnlyRole,
  SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS,
} from "@lcode/shared/specialist-role-presets";
import type { ReadFileStateMap } from "../tool/types.js";
import { createReadFileStateKey } from "../tool/read-file-state.js";
import { resolveWorkspacePath } from "../tool/path-policy.js";
import { projectPathApi } from "../tool/project-routing.js";
import { buildExploreAgentPrompt } from "./explore.js";
import { buildExploreAllowedTools } from "./explore-tools.js";
import {
  isBuiltInExploreAgentProfile,
  normalizeAgentProfiles,
  type AgentProfile,
  type BuiltInSubagentModelSelectionOverrides,
} from "./profile.js";
import { resolveSubagentSkillPort } from "./child-skill-policy.js";
import { createOfficialCuaPolicy } from "./computer-use-policy.js";
import {
  normalizeSubagentWritablePaths,
  resolveTesterFiles,
  wrapToolOperationAdmissionWithReadOnlyGuard,
  wrapToolOperationAdmissionWithWriteScope,
} from "./write-scope.js";
import type { SubagentEvidenceIndex } from "./evidence-summary.js";
import { isWorkflowActorRole, type WorkflowActorRole } from "./policy-mixins.js";

/** 硬只读模式下必须在工具池层剔除的文件修改工具。 */
export const READ_ONLY_MUTATING_TOOLS = SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS;

export interface WorkflowActorPersonaInput {
  name?: string;
  system?: string;
  profile?: string;
  readOnly?: boolean;
  writablePaths?: readonly string[];
  role?: WorkflowActorRole;
}

export interface ResolveWorkflowActorRuntimePolicyInput {
  actorId: string;
  persona: WorkflowActorPersonaInput;
  profiles?: readonly AgentProfile[];
  builtInModelSelectionOverrides?: BuiltInSubagentModelSelectionOverrides;
  mandatoryDisallowedTools: readonly string[];
  workingDirectory: string;
  workspaceRoot: string;
  parentToolOperationAdmission?: ToolOperationAdmissionPort;
  skillPort?: SkillPort;
  embeddedSearchEnabled?: boolean;
  logger?: Logger;
}

export interface ResolvedWorkflowActorRuntimePolicy {
  profile?: AgentProfile;
  effectiveReadOnly: boolean;
  toolAllowlist?: readonly string[];
  toolDisallowlist: readonly string[];
  writablePaths?: readonly string[];
  toolOperationAdmission?: ToolOperationAdmissionPort;
  personaPrompt?: string;
  profileModelSelection?: ModelSelection;
  skipUserInstructions: boolean;
  skillPort?: SkillPort;
  role?: WorkflowActorRole;
}

/** 按名称解析已注册的 AgentProfile（精确匹配优先，再忽略大小写）。 */
export function findRegisteredAgentProfile(
  profileName: string | undefined,
  profiles: readonly AgentProfile[],
): AgentProfile | undefined {
  const trimmed = profileName?.trim();
  if (!trimmed) return undefined;
  const exact = profiles.find((profile) => profile.name === trimmed);
  if (exact) return exact;
  const lowered = trimmed.toLowerCase();
  return profiles.find((profile) => profile.name.toLowerCase() === lowered);
}

/**
 * 为动态工作流 actor 统一推导运行策略：
 * - 复用内置/项目/用户 AgentProfile（含 Explore 只读工具集、系统提示、技能与默认模型）；
 * - `readOnly: true`（或内置 Explore / plan profile）在工具池层硬剔除 Edit/Write/NotebookEdit；
 * - 非只读且声明 `writablePaths` 时，复用共享 `wrapToolOperationAdmissionWithWriteScope` 阻断越界写入；
 * - 始终保留强制工作流黑名单（ACTOR_DISALLOWED_TOOLS）。
 */
export function resolveWorkflowActorRuntimePolicy(
  input: ResolveWorkflowActorRuntimePolicyInput,
): ResolvedWorkflowActorRuntimePolicy {
  const activeProfiles = normalizeAgentProfiles(input.profiles ?? [], {
    builtInModelSelectionOverrides: input.builtInModelSelectionOverrides,
  });
  const requestedProfile = input.persona.profile?.trim();
  const profile = findRegisteredAgentProfile(requestedProfile, activeProfiles);
  if (requestedProfile && !profile) {
    input.logger?.warn?.("Workflow actor requested unknown AgentProfile; falling back to default", {
      actorId: input.actorId,
      event: "dynamic_workflow.actor_profile.unknown",
      module: "core.subagent",
      requestedProfile,
    });
  }

  const builtInExplore = profile !== undefined && isBuiltInExploreAgentProfile(profile);
  // 脚本只能收紧权限，显式 false 不能取消角色自身的只读保护。
  const effectiveReadOnly =
    input.persona.readOnly === true || (profile !== undefined && isStrictReadOnlyRole(profile));

  const disallowed = new Set<string>(input.mandatoryDisallowedTools);
  for (const toolName of profile?.disallowedTools ?? []) {
    disallowed.add(toolName);
  }
  let toolAllowlist: readonly string[] | undefined;
  if (builtInExplore) {
    toolAllowlist = buildExploreAllowedTools({
      embeddedSearchEnabled: input.embeddedSearchEnabled === true,
    });
  } else if (profile?.tools && profile.tools.length > 0) {
    toolAllowlist = [...profile.tools];
  }

  const requestedPaths = effectiveReadOnly
    ? undefined
    : normalizeSubagentWritablePaths(
        input.persona.writablePaths,
        input.workingDirectory,
        input.workspaceRoot,
      );

  const testerFiles = resolveTesterFiles(profile, requestedPaths, input.workspaceRoot);
  const normalizedWritablePaths = effectiveReadOnly ? undefined : (testerFiles ?? requestedPaths);
  if (effectiveReadOnly || testerFiles?.length === 0) {
    for (const toolName of READ_ONLY_MUTATING_TOOLS) disallowed.add(toolName);
  }

  const toolOperationAdmission = effectiveReadOnly
    ? wrapToolOperationAdmissionWithReadOnlyGuard(input.parentToolOperationAdmission, {
        agentId: input.actorId,
        scopeLabel: "read-only workflow actor",
        reasonPrefix: "workflow_readonly",
      })
    : normalizedWritablePaths
      ? wrapToolOperationAdmissionWithWriteScope(input.parentToolOperationAdmission, {
          agentId: input.actorId,
          writablePaths: normalizedWritablePaths,
          exactFiles: testerFiles !== undefined,
          workspaceRoot: input.workspaceRoot,
        })
      : input.parentToolOperationAdmission;

  const profileSystemPrompt =
    profile === undefined
      ? undefined
      : builtInExplore && profile.systemPrompt.trim().length === 0
        ? buildExploreAgentPrompt({ embeddedSearchEnabled: input.embeddedSearchEnabled === true })
        : profile.systemPrompt.trim() || undefined;
  const authoredSystem = input.persona.system?.trim() || undefined;
  const personaPrompt = [profileSystemPrompt, authoredSystem]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join("\n\n");

  const skillPort = profile?.skills
    ? resolveSubagentSkillPort(
        input.skillPort,
        profile.skills,
        createOfficialCuaPolicy(new Set(), [], undefined),
      )
    : input.skillPort;

  const role = isWorkflowActorRole(input.persona.role) ? input.persona.role : undefined;

  return {
    ...(profile === undefined ? {} : { profile }),
    effectiveReadOnly,
    ...(toolAllowlist === undefined ? {} : { toolAllowlist }),
    toolDisallowlist: [...disallowed],
    ...(normalizedWritablePaths === undefined ? {} : { writablePaths: normalizedWritablePaths }),
    ...(toolOperationAdmission === undefined ? {} : { toolOperationAdmission }),
    ...(personaPrompt.length > 0 ? { personaPrompt } : {}),
    ...(profile?.modelSelection === undefined
      ? {}
      : { profileModelSelection: profile.modelSelection }),
    skipUserInstructions: profile?.injectAgentsMd === false,
    ...(skillPort === undefined ? {} : { skillPort }),
    ...(role === undefined ? {} : { role }),
  };
}

/**
 * 从父会话内存态 `readFileState` 与 `subagentEvidenceIndex` 构造有界只读工作流种子。
 * 不执行任何磁盘 I/O，不授予子 actor 编辑新鲜度。
 */
export function buildWorkflowSeedEvidenceFromRuntime(input: {
  seed: CreateWorkflowInvestigationSeed;
  readFileState: ReadFileStateMap;
  subagentEvidenceIndex: SubagentEvidenceIndex;
  workingDirectory: string;
  workspaceRoot: string;
  workspaceIdentity?: string;
  now?: Date;
}): WorkflowSeedEvidence | undefined {
  const api = projectPathApi(input.workspaceRoot);
  const workspaceKey = input.workspaceIdentity?.trim() || input.workspaceRoot;
  const files: WorkflowSeedEvidenceFile[] = [];
  const seen = new Set<string>();
  let totalChars = 0;

  const summary = input.seed.summary?.trim().slice(0, WORKFLOW_SEED_MAX_SUMMARY_CHARS);
  if (summary) totalChars += summary.length;

  const pushFile = (item: WorkflowSeedEvidenceFile): void => {
    if (files.length >= WORKFLOW_SEED_MAX_FILES) return;
    const key =
      api.sep === "\\"
        ? api.normalize(item.file_path).toLowerCase()
        : api.normalize(item.file_path);
    if (seen.has(key)) return;
    const cost = item.file_path.length + (item.excerpt?.length ?? 0) + 64;
    if (totalChars + cost > WORKFLOW_SEED_MAX_TOTAL_CHARS) return;
    seen.add(key);
    totalChars += cost;
    files.push(item);
  };

  for (const ref of input.seed.files ?? []) {
    if (files.length >= WORKFLOW_SEED_MAX_FILES) break;
    let resolvedPath: string;
    try {
      resolvedPath = resolveWorkspacePath({
        inputPath: ref.file_path,
        operation: "read",
        workingDirectory: input.workingDirectory,
        workspaceRoot: input.workspaceRoot,
      });
    } catch {
      continue;
    }
    const relative = api.relative(input.workspaceRoot, resolvedPath);
    if (api.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${api.sep}`)) {
      continue;
    }
    const entry = input.readFileState.get(
      createReadFileStateKey(resolvedPath, ref.offset, ref.limit),
    );
    if (
      !entry ||
      entry.isPartialView ||
      entry.sourceTool === "Write" ||
      entry.sourceTool === "Edit"
    ) {
      continue;
    }
    const samePath =
      api.sep === "\\"
        ? api.normalize(entry.path).toLowerCase() === api.normalize(resolvedPath).toLowerCase()
        : api.normalize(entry.path) === api.normalize(resolvedPath);
    if (!samePath) continue;
    if (ref.revisionId !== undefined && entry.revisionId !== ref.revisionId) continue;

    const excerpt = entry.content.slice(0, WORKFLOW_SEED_MAX_EXCERPT_CHARS);
    pushFile({
      file_path: entry.path,
      source: "parent_read",
      ...(entry.offset !== undefined && entry.offset > 0 ? { offset: entry.offset } : {}),
      ...(entry.limit !== undefined && entry.limit > 0 ? { limit: entry.limit } : {}),
      ...(entry.revisionId ? { revisionId: entry.revisionId } : {}),
      excerpt,
      ...(entry.content.length > WORKFLOW_SEED_MAX_EXCERPT_CHARS ? { excerptTruncated: true } : {}),
    });
  }

  if (input.seed.include_subagent_evidence !== false) {
    const records = input.subagentEvidenceIndex.list(workspaceKey).reverse();
    for (const record of records) {
      if (files.length >= WORKFLOW_SEED_MAX_FILES) break;
      pushFile({
        file_path: record.file_path,
        source: "subagent_observed",
        ...(record.offset !== undefined ? { offset: record.offset } : {}),
        ...(record.limit !== undefined ? { limit: record.limit } : {}),
        ...(record.revisionId ? { revisionId: record.revisionId } : {}),
        ...(record.modified ? { modified: true } : {}),
      });
    }
  }

  if (!summary && files.length === 0) return undefined;
  return {
    ...(summary ? { summary } : {}),
    files,
    workspaceIdentity: workspaceKey,
    generatedAt: (input.now ?? new Date()).toISOString(),
  };
}

/** 将有界只读工作流种子格式化为 actor 身份提示段；不含编辑授权。 */
export function formatWorkflowSeedEvidenceSection(
  seed: WorkflowSeedEvidence | undefined,
): string | undefined {
  if (!seed || (!seed.summary && seed.files.length === 0)) return undefined;
  const lines = [
    "<workflow_seed_evidence>",
    "Read-only background seed from the parent session or prior subagents. It does NOT grant edit freshness or verify current disk state — re-read any file before editing or citing exact current lines.",
  ];
  if (seed.summary) {
    lines.push(`Summary: ${seed.summary}`);
  }
  for (const file of seed.files) {
    const meta: string[] = [file.source];
    if (file.offset !== undefined && file.limit !== undefined) {
      meta.push(`lines ${file.offset}-${file.offset + file.limit - 1}`);
    } else if (file.offset !== undefined) {
      meta.push(`from line ${file.offset}`);
    }
    if (file.revisionId) {
      meta.push(`rev:${file.revisionId.slice(0, 12)}`);
    }
    if (file.modified) {
      meta.push("modified");
    }
    lines.push(`- ${file.file_path} (${meta.join(", ")})`);
    if (file.excerpt) {
      const suffix = file.excerptTruncated ? "\n[excerpt truncated]" : "";
      lines.push(`  Excerpt:\n${file.excerpt}${suffix}`);
    }
  }
  lines.push("</workflow_seed_evidence>");
  return lines.join("\n");
}
