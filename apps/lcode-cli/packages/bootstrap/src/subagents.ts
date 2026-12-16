import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { migrateUserSubagentMarkdown, migrateSubagentStateFile } from "@lcode/shared/node";
import {
  parseAgentProfileFromMarkdown,
  type AgentProfile,
  type AgentProfileParseDiagnostic,
} from "@lcode/core";
import type { Logger, PluginMetadata } from "@lcode/contracts";
import {
  createAgentStateId,
  resolveModelPlanPolicy,
  type ModelPlanPolicy,
  createPluginAgentStateId,
  type BuiltInSubagentModelSelectionOverrides,
  type PluginSubagentModelSelectionOverrides,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";

import {
  BUILT_IN_SPECIALIST_ROLE_NAMES,
  isolatedRoleName,
  resolveTeamRoles,
  teamAllowsRole,
} from "@lcode/shared/specialist-role-presets";
import { createBuiltInSpecialistProfiles } from "./built-in-specialists.js";
import { readAgentState, readLatestSubagentModelOverrides } from "./subagents-state.js";

export { readLatestSubagentModelOverrides };

interface LoadLCodeAgentProfilesInput {
  logger?: Logger;
  storageRoot: string;
  workingDirectory: string;
  workspaceIdentity?: string;
  /** Worktree / 执行工作集会话传入源项目路径与身份，使项目角色策略与模型方案对齐「项目配置」。 */
  policyWorkspacePath?: string;
  policyWorkspaceIdentity?: string;
  /** 热读路径跳过磁盘迁移检查，避免每轮重复扫描旧格式文件。 */
  skipMigration?: boolean;
}

interface LoadLCodeAgentProfilesResult {
  modelPlanPolicy?: ModelPlanPolicy;
  teamRoles?: Pick<ReadonlySet<string>, "has">;
  reservedNames?: string[];
  disabledAgentIds?: ReadonlySet<string>;
  builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
  pluginAgentModelSelectionOverrides: PluginSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides: WorkflowRoleModelSelectionOverrides;
  autoRoleDelegation: boolean;
  diagnostics: AgentProfileParseDiagnostic[];
  profiles: AgentProfile[];
}

interface LoadPluginAgentProfilesInput {
  logger?: Logger;
  plugins: readonly PluginMetadata[];
  teamRoles?: Pick<ReadonlySet<string>, "has">;
  disabledAgentIds?: ReadonlySet<string>;
  reservedProfileNames?: Iterable<string>;
  /** 来自已完成存储迁移的启动快照；不在插件 loader 另读磁盘或查询账号。 */
  modelSelectionOverrides?: PluginSubagentModelSelectionOverrides;
}

interface ParsedPluginAgentProfile {
  bareName: string;
  plugin: PluginMetadata;
  profile: AgentProfile;
}

const RESERVED_AGENT_NAMES = new Set(["general-purpose", "Explore"]);

export async function loadLCodeAgentProfiles(
  input: LoadLCodeAgentProfilesInput,
): Promise<LoadLCodeAgentProfilesResult> {
  const diagnostics: AgentProfileParseDiagnostic[] = [];
  if (!input.skipMigration) {
    const migration = await migrateUserSubagentMarkdown(join(input.storageRoot, "agents"));
    await migrateSubagentStateFile(join(input.storageRoot, "v2", "agents-state.json"));
    for (const failure of migration.failures) {
      diagnostics.push({
        code: "agent_read_failed",
        message: "Subagent Markdown migration failed; original file preserved",
        path: failure.path,
      });
      input.logger?.warn("Subagent Markdown migration failed", {
        module: "bootstrap.subagents",
        path: failure.path,
        error: String(failure.error),
      });
    }
  }
  const roots = [
    { path: join(input.storageRoot, "agents"), source: "user" as const },
    { path: join(input.workingDirectory, ".lcode", "agents"), source: "project" as const },
  ];
  const files = roots.flatMap((root) =>
    listMarkdownFiles(root.path).map((filePath) => ({
      root,
      filePath,
      isolated: isolatedRoleName(basename(filePath)),
    })),
  );
  const isolatedNames = files.flatMap((file) => (file.isolated ? [file.isolated] : []));
  const hasPolicyOverride =
    Boolean(input.policyWorkspacePath?.trim()) || Boolean(input.policyWorkspaceIdentity?.trim());
  const policyPath = input.policyWorkspacePath?.trim() || input.workingDirectory;
  const policyIdentity = hasPolicyOverride
    ? input.policyWorkspaceIdentity?.trim() || undefined
    : input.workspaceIdentity;
  const agentState = readAgentState(input.storageRoot);
  const teamRoles = agentState.unavailable
    ? new Set<string>()
    : resolveTeamRoles(agentState, policyPath, policyIdentity, isolatedNames);
  const profilesByName = createBuiltInSpecialistProfiles(agentState);
  const reservedNames = new Set<string>(BUILT_IN_SPECIALIST_ROLE_NAMES);

  for (const { root, filePath, isolated } of files) {
    // 先检查文件名授权，避免未选项目解析隔离提示词或回退到同名内置角色。
    if (isolated !== undefined) {
      reservedNames.add(isolated);
      if (!teamRoles?.has(isolated)) continue;
    }
    let content: string;
    try {
      content = readFileSync(filePath, "utf8");
    } catch (error) {
      // 并发删除或 Windows 瞬时文件锁不应中止整个角色加载链路，记录诊断后跳过该文件。
      const message = error instanceof Error ? error.message : String(error);
      diagnostics.push({
        code: "agent_read_failed",
        message: `Failed to read agent profile: ${message}`,
        path: filePath,
      });
      input.logger?.warn("Failed to read agent profile file", {
        error: message,
        module: "bootstrap.subagents",
        path: filePath,
      });
      continue;
    }
    const result = parseAgentProfileFromMarkdown({
      content,
      path: filePath,
      source: root.source,
    });
    if (result.diagnostic) {
      diagnostics.push(result.diagnostic);
      input.logger?.warn("Agent profile diagnostic", {
        code: result.diagnostic.code,
        message: result.diagnostic.message,
        module: "bootstrap.subagents",
        path: filePath,
      });
    }
    if (result.profile) {
      const profile = sanitizeProjectAgentProfile(result.profile);
      const key = profile.name.trim().toLowerCase();
      if (isolated !== undefined && isolated !== key) continue;
      reservedNames.add(key);
      if (isDisabledUserProfile(profile, agentState.disabledAgentIds)) {
        // 若用户在设置页显式禁用了同名用户/项目自定义角色，同时移除同名的内置回退项，避免“禁用反而回退内置生效”。
        profilesByName.delete(key);
        continue;
      }
      profilesByName.set(key, profile);
    }
  }
  const profiles = [...profilesByName.values()].filter((profile) =>
    teamAllowsRole(teamRoles, profile.name),
  );

  input.logger?.debug("Agent profiles loaded", {
    diagnosticCount: diagnostics.length,
    module: "bootstrap.subagents",
    profileCount: profiles.length,
  });

  return {
    teamRoles,
    modelPlanPolicy: resolveModelPlanPolicy(
      agentState.modelPlans,
      policyIdentity?.trim() || policyPath,
    ),
    reservedNames: [...reservedNames],
    disabledAgentIds: agentState.disabledAgentIds,
    builtInModelSelectionOverrides: agentState.builtInModelSelectionOverrides,
    pluginAgentModelSelectionOverrides: agentState.pluginAgentModelSelectionOverrides,
    workflowRoleModelSelectionOverrides: agentState.workflowRoleModelSelectionOverrides,
    autoRoleDelegation: agentState.autoRoleDelegation,
    diagnostics,
    profiles,
  };
}

function sanitizeProjectAgentProfile(profile: AgentProfile): AgentProfile {
  if (
    profile.source !== "project" ||
    profile.permissionMode === undefined ||
    profile.permissionMode === "plan"
  ) {
    return profile;
  }

  // 项目级 .lcode/agents/*.md 是仓库内容，禁止通过 frontmatter 放宽权限；
  // 但严格收紧的只读 "plan" 必须保留，与内置/UI 只读标记保持一致。
  const { permissionMode: _permissionMode, ...safeProfile } = profile;
  return safeProfile;
}

export function loadPluginAgentProfiles(
  input: LoadPluginAgentProfilesInput,
): LoadLCodeAgentProfilesResult {
  const diagnostics: AgentProfileParseDiagnostic[] = [];
  const parsedProfiles: ParsedPluginAgentProfile[] = [];
  const reservedProfileNames = new Set(
    [...RESERVED_AGENT_NAMES, ...(input.reservedProfileNames ?? [])].map((name) =>
      name.trim().toLowerCase(),
    ),
  );

  for (const plugin of input.plugins) {
    if (!plugin.enabled) continue;
    const agents = plugin.components.find((group) => group.kind === "agent")?.items ?? [];
    for (const agent of agents) {
      const filePath = join(plugin.rootPath, "agents", `${agent.name}.md`);
      const result = parsePluginAgentProfile({ filePath, logger: input.logger, plugin });
      if (result.diagnostic) diagnostics.push(result.diagnostic);
      if (result.parsed) parsedProfiles.push(result.parsed);
    }
  }

  const bareNameCounts = countBareProfileNames(parsedProfiles);
  const profiles: AgentProfile[] = [];
  for (const parsed of parsedProfiles) {
    const override =
      input.modelSelectionOverrides?.[createPluginAgentStateId(parsed.plugin.id, parsed.bareName)];
    // 先替换完整选择再展开别名，避免同一插件的两个调用入口使用不同模型/档位。
    const canonical = {
      ...namespacePluginAgentProfile(parsed),
      agentStateId: createPluginAgentStateId(parsed.plugin.id, parsed.bareName),
      ...(override ? { modelSelection: override } : {}),
    };
    // 插件别名和限定名共享团队资格，避免未选角色以裸名重新出现。
    if (
      !teamAllowsRole(input.teamRoles, canonical.name) ||
      input.disabledAgentIds?.has(createPluginAgentStateId(parsed.plugin.id, parsed.bareName))
    )
      continue;
    profiles.push(canonical);

    const bareName = parsed.bareName.trim();
    const bareNameKey = bareName.toLowerCase();
    if (bareNameCounts.get(bareNameKey) === 1 && !reservedProfileNames.has(bareNameKey)) {
      profiles.push({ ...canonical, name: bareName });
    } else if (reservedProfileNames.has(bareNameKey)) {
      diagnostics.push({
        code: "agent_ambiguous_name",
        message: `Plugin agent bare name conflicts with an existing profile; use ${canonical.name}: ${bareName}`,
        path: canonical.path,
      });
    } else if ((bareNameCounts.get(bareNameKey) ?? 0) > 1) {
      diagnostics.push({
        code: "agent_ambiguous_name",
        message: `Plugin agent bare name is ambiguous; use ${canonical.name}: ${bareName}`,
        path: canonical.path,
      });
    }
  }

  input.logger?.debug("Plugin agent profiles loaded", {
    diagnosticCount: diagnostics.length,
    module: "bootstrap.subagents",
    profileCount: profiles.length,
  });

  return {
    builtInModelSelectionOverrides: {},
    pluginAgentModelSelectionOverrides: {},
    workflowRoleModelSelectionOverrides: {},
    autoRoleDelegation: true,
    diagnostics,
    profiles,
  };
}

function parsePluginAgentProfile(input: {
  filePath: string;
  logger?: Logger;
  plugin: PluginMetadata;
}): { diagnostic?: AgentProfileParseDiagnostic; parsed?: ParsedPluginAgentProfile } {
  try {
    const content = readFileSync(input.filePath, "utf8");
    const result = parseAgentProfileFromMarkdown({
      content,
      path: input.filePath,
      source: "user",
    });
    if (result.diagnostic) {
      input.logger?.warn("Plugin agent profile diagnostic", {
        code: result.diagnostic.code,
        message: result.diagnostic.message,
        module: "bootstrap.subagents",
        path: input.filePath,
        pluginId: input.plugin.id,
      });
      if (!result.profile) return { diagnostic: result.diagnostic };
    }
    if (!result.profile) return {};
    return {
      ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
      parsed: {
        bareName: result.profile.name,
        plugin: input.plugin,
        profile: result.profile,
      },
    };
  } catch (error) {
    return {
      diagnostic: {
        code: "agent_read_failed",
        message:
          error instanceof Error ? error.message : `Failed to read plugin agent: ${input.filePath}`,
        path: input.filePath,
      },
    };
  }
}

function namespacePluginAgentProfile(parsed: ParsedPluginAgentProfile): AgentProfile {
  return {
    ...parsed.profile,
    name: `${parsed.plugin.name}:${parsed.bareName}`,
  };
}

function countBareProfileNames(
  parsedProfiles: readonly ParsedPluginAgentProfile[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const parsed of parsedProfiles) {
    const key = parsed.bareName.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function isDisabledUserProfile(
  profile: AgentProfile,
  disabledAgentIds: ReadonlySet<string>,
): boolean {
  if (profile.source !== "user" && profile.source !== "project") {
    return false;
  }
  return disabledAgentIds.has(
    createAgentStateId({
      name: profile.name,
      scope: profile.source === "project" ? "workspace" : "user",
      source: "user",
    }),
  );
}

function listMarkdownFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  if (!statSync(root).isDirectory()) return [];

  const result: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      result.push(...listMarkdownFiles(path));
      continue;
    }
    if (entry.isFile() && /\.(md|markdown)$/iu.test(entry.name)) {
      result.push(path);
    }
  }
  return result.sort((left, right) => left.localeCompare(right));
}
