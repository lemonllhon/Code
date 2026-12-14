import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { migrateUserSubagentMarkdown, migrateSubagentStateFile } from "@lcode/shared/node";
import {
  parseAgentProfileFromMarkdown,
  type AgentProfile,
  type AgentProfileParseDiagnostic,
} from "@lcode/core";
import type { Logger, PluginMetadata } from "@lcode/contracts";
import {
  createAgentStateId,
  createPluginAgentStateId,
  parsePluginSubagentModelSelectionOverrides,
  parseWorkflowRoleModelSelectionOverrides,
  modelSelectionSchema,
  type BuiltInSubagentModelSelectionOverrides,
  type PluginSubagentModelSelectionOverrides,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";

import { ALL_BUILT_IN_SUBAGENT_NAMES } from "@lcode/shared/specialist-role-presets";
import { createBuiltInSpecialistProfiles } from "./built-in-specialists.js";

interface LoadLCodeAgentProfilesInput {
  logger?: Logger;
  storageRoot: string;
  workingDirectory: string;
  /** 热读路径跳过磁盘迁移检查，避免每轮重复扫描旧格式文件。 */
  skipMigration?: boolean;
}

interface LoadLCodeAgentProfilesResult {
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
  const agentState = readAgentState(input.storageRoot);
  const profilesByName = createBuiltInSpecialistProfiles(agentState);

  for (const root of roots) {
    for (const filePath of listMarkdownFiles(root.path)) {
      const content = readFileSync(filePath, "utf8");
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
        if (isDisabledUserProfile(profile, agentState.disabledAgentIds)) {
          // 若用户在设置页显式禁用了同名用户/项目自定义角色，同时移除同名的内置回退项，避免“禁用反而回退内置生效”。
          profilesByName.delete(key);
          continue;
        }
        profilesByName.set(key, profile);
      }
    }
  }
  const profiles = [...profilesByName.values()];

  input.logger?.debug("Agent profiles loaded", {
    diagnosticCount: diagnostics.length,
    module: "bootstrap.subagents",
    profileCount: profiles.length,
  });

  return {
    builtInModelSelectionOverrides: agentState.builtInModelSelectionOverrides,
    pluginAgentModelSelectionOverrides: agentState.pluginAgentModelSelectionOverrides,
    workflowRoleModelSelectionOverrides: agentState.workflowRoleModelSelectionOverrides,
    autoRoleDelegation: agentState.autoRoleDelegation,
    diagnostics,
    profiles,
  };
}

function sanitizeProjectAgentProfile(profile: AgentProfile): AgentProfile {
  if (profile.source !== "project" || profile.permissionMode === undefined) {
    return profile;
  }

  // 项目级 .lcode/agents/*.md 是仓库内容，不能通过 frontmatter
  // 把 child runtime 切到 bypass/yolo；用户级与受信插件 profile 不受影响。
  const { permissionMode: _permissionMode, ...safeProfile } = profile;
  return safeProfile;
}

export function loadPluginAgentProfiles(
  input: LoadPluginAgentProfilesInput,
): LoadLCodeAgentProfilesResult {
  const diagnostics: AgentProfileParseDiagnostic[] = [];
  const parsedProfiles: ParsedPluginAgentProfile[] = [];
  const reservedProfileNames = new Set([
    ...RESERVED_AGENT_NAMES,
    ...(input.reservedProfileNames ?? []),
  ]);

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
      ...(override ? { modelSelection: override } : {}),
    };
    profiles.push(canonical);

    const bareName = parsed.bareName.trim();
    if (bareNameCounts.get(bareName) === 1 && !reservedProfileNames.has(bareName)) {
      profiles.push({ ...canonical, name: bareName });
    } else if (reservedProfileNames.has(bareName)) {
      diagnostics.push({
        code: "agent_ambiguous_name",
        message: `Plugin agent bare name conflicts with an existing profile; use ${canonical.name}: ${bareName}`,
        path: canonical.path,
      });
    } else if ((bareNameCounts.get(bareName) ?? 0) > 1) {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countBareProfileNames(
  parsedProfiles: readonly ParsedPluginAgentProfile[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const parsed of parsedProfiles) {
    const name = parsed.bareName.trim();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function readAgentState(storageRoot: string): {
  builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
  pluginAgentModelSelectionOverrides: PluginSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides: WorkflowRoleModelSelectionOverrides;
  autoRoleDelegation: boolean;
  disabledAgentIds: Set<string>;
} {
  try {
    const raw = readFileSync(join(storageRoot, "v2", "agents-state.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      builtInModelSelectionOverrides?: unknown;
      pluginAgentModelSelectionOverrides?: unknown;
      workflowRoleModelSelectionOverrides?: unknown;
      autoRoleDelegation?: unknown;
      disabledAgentIds?: unknown;
    };
    return {
      pluginAgentModelSelectionOverrides: parsePluginSubagentModelSelectionOverrides(
        parsed.pluginAgentModelSelectionOverrides,
      ),
      builtInModelSelectionOverrides: normalizeBuiltInSelectionOverrides(
        parsed.builtInModelSelectionOverrides,
      ),
      workflowRoleModelSelectionOverrides: parseWorkflowRoleModelSelectionOverrides(
        parsed.workflowRoleModelSelectionOverrides,
      ),
      autoRoleDelegation:
        typeof parsed.autoRoleDelegation === "boolean" ? parsed.autoRoleDelegation : true,
      disabledAgentIds: new Set(
        Array.isArray(parsed.disabledAgentIds)
          ? parsed.disabledAgentIds.filter(
              (id): id is string => typeof id === "string" && id.trim().length > 0,
            )
          : [],
      ),
    };
  } catch {
    return {
      builtInModelSelectionOverrides: {},
      pluginAgentModelSelectionOverrides: {},
      workflowRoleModelSelectionOverrides: {},
      autoRoleDelegation: true,
      disabledAgentIds: new Set(),
    };
  }
}

/**
 * 读取磁盘上最新的 `v2/agents-state.json` 模型覆盖快照（文件不存在或不可读时返回 undefined，
 * 以便调用方回退启动期/测试内存注入值；文件存在时以磁盘权威文件为准，支持设置页修改或重置立即生效）。
 */
export function readLatestSubagentModelOverrides(storageRoot: string | undefined):
  | {
      builtInModelSelectionOverrides: BuiltInSubagentModelSelectionOverrides;
      workflowRoleModelSelectionOverrides: WorkflowRoleModelSelectionOverrides;
    }
  | undefined {
  if (!storageRoot) return undefined;
  const statePath = join(storageRoot, "v2", "agents-state.json");
  if (!existsSync(statePath)) return undefined;
  try {
    const state = readAgentState(storageRoot);
    return {
      builtInModelSelectionOverrides: state.builtInModelSelectionOverrides,
      workflowRoleModelSelectionOverrides: state.workflowRoleModelSelectionOverrides,
    };
  } catch {
    return undefined;
  }
}

function normalizeBuiltInSelectionOverrides(
  structured: unknown,
): BuiltInSubagentModelSelectionOverrides {
  const result: BuiltInSubagentModelSelectionOverrides = {};
  const structuredRecord = isRecord(structured) ? structured : {};
  for (const name of ALL_BUILT_IN_SUBAGENT_NAMES) {
    const parsed = modelSelectionSchema.safeParse(structuredRecord[name]);
    if (parsed.success) result[name] = parsed.data;
  }
  return result;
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
