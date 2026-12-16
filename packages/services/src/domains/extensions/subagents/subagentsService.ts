import { updateModelPlanState } from "./modelPlans.js";
import {
  applyRuntimePrecedence,
  projectRoleTeams,
  removeDeletedRoleReferences,
  renameRoleReferences,
  updateRoleTeam,
} from "./roleTeams.js";
/* eslint-disable max-lines */
import { access, mkdir, readFile, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { atomicWriteText } from "#src/foundation/fs/atomicFileUtils.js";
import {
  WORKFLOW_ACTOR_ROLES,
  createAgentStateId,
  type RoleTeamMutation,
  type ModelPlanMutation,
  createPluginAgentStateId,
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  isRetiredZCodePluginId,
  type AgentCreateParams,
  type AgentDeleteParams,
  type AgentDiagnostic,
  type AgentSummary,
  type AgentUpdateParams,
  type AgentsCapability,
  type AgentsListResult,
  type AutoRoleDelegationParams,
  type BuiltInSubagentModelOverrideParams,
  type BuiltInSubagentModelSelectionOverrides,
  type ImportRolesParams,
  type ImportRolesResult,
  type PluginSubagentModelOverrideParams,
  type WorkflowRoleModelOverrideParams,
  type SubagentsListMode,
  type LCodeProvider,
} from "@lcode/shared";
import {
  isolatedRoleName,
  roleFileName,
  isBuiltInSpecialistRoleName,
  isBuiltInSubagentName,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import { createBuiltInSpecialistAgentSummaries, importRolesToDisk } from "./roleBundleTransfer.js";
import {
  assertSafeSubagentFilePathForDelete,
  collectExistingAgentNamesInDir,
  isPathInsideRoot,
  isSameFilePathOnDisk,
  resolveDeleteAllowedRoots,
  sanitizeAndValidateSubAgentConfig,
} from "./subagentFileSafety.js";
import { normalizeSubagentModelSelection } from "./subagentModelSelection.js";
import {
  discoverFileAgents,
  collectAgentMarkdownPaths,
  parseSubagentFile,
} from "./subagentFileDiscovery.js";
import { serializeSubagentMarkdown, parseSubagentMarkdown } from "./subagentMarkdown.js";
import {
  isRecord,
  mutateAgentStateFile,
  readAgentStateFile,
  type AgentsStateFile,
} from "./subagentStateFile.js";
import {
  resolveSubagentStateFile,
  resolveUserHomeDir,
  resolveUserSubagentRoot,
  resolveWorkspaceSubagentRoot,
  resolveLCodeStorageRoot,
  type SubagentStorageOptions,
} from "./subagentStorage.js";
import type { ISubagentsService } from "./subagents.js";
import {
  migrateUserSubagentMarkdown,
  migrateSubagentStateFile,
  scanOfficialPluginCacheRoots,
} from "@lcode/shared/node";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

const subagentLogger = createServiceLogger("subagents");
const WORKFLOW_ROLE_SET = new Set<string>(WORKFLOW_ACTOR_ROLES);

interface InstalledPluginsStateFile {
  plugins?: unknown;
}

interface PluginConfigSummary {
  enabledPlugins: Record<string, boolean>;
  suppressedBuiltins: string[];
}

interface InstalledPluginRecord {
  id: string;
  installPath: string;
  name: string;
  scope?: "user" | "workspace";
  projectPath?: string;
}

interface SubagentsServiceOptions extends SubagentStorageOptions {
  isDesktopRuntime?: boolean;
}

interface PluginAgentDiscovery {
  profiles: AgentSummary[];
  runtimeAgents: AgentSummary[];
}

const CORE_BUILT_IN_AGENT_NAME_KEYS = new Set(["general-purpose", "explore"]);
const PLUGIN_MANIFEST_PATHS = [
  join(".lcode-plugin", "plugin.json"),
  join(".claude-plugin", "plugin.json"),
  join(".codex-plugin", "plugin.json"),
] as const;

function createBuiltInAgents(
  modelSelectionOverrides: BuiltInSubagentModelSelectionOverrides = {},
): AgentSummary[] {
  const generalPurposeOverride = modelSelectionOverrides["general-purpose"];
  const exploreOverride = modelSelectionOverrides.Explore;
  return [
    {
      id: createAgentStateId({
        name: "general-purpose",
        scope: "built-in",
        source: "built-in",
      }),
      name: "general-purpose",
      description:
        "General-purpose agent for researching complex questions, searching for code, and executing multi-step tasks.",
      // 内置子智能体使用显式身份色，避免 UI 按名称 hash 后把 general-purpose 显示为红色。
      color: "blue",
      injectAgentsMd: true,
      modelSelection: generalPurposeOverride,
      modelSelectionOverride: generalPurposeOverride,
      systemPrompt: "",
      tools: ["*"],
      path: "built-in:general-purpose",
      scope: "built-in",
      source: "built-in",
      enabled: true,
      readOnly: true,
    },
    {
      id: createAgentStateId({
        name: "Explore",
        scope: "built-in",
        source: "built-in",
      }),
      name: "Explore",
      description: "Read-only search agent for broad fan-out searches.",
      color: "cyan",
      injectAgentsMd: false,
      modelSelection: exploreOverride,
      modelSelectionOverride: exploreOverride,
      systemPrompt: "",
      // 与 CLI profile.ts 内置 Explore 工具面保持一致，避免设置页工具数量漂移。
      tools: [
        "Bash",
        "BashBatch",
        "Glob",
        "Grep",
        "Outline",
        "LSP",
        "Read",
        "WebFetch",
        "WebSearch",
        "TodoWrite",
      ],
      path: "built-in:Explore",
      scope: "built-in",
      source: "built-in",
      enabled: true,
      readOnly: true,
    },
    ...createBuiltInSpecialistAgentSummaries(modelSelectionOverrides),
  ];
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function resolveCapabilities(options?: SubagentsServiceOptions): AgentsCapability {
  const isDesktopRuntime = options?.isDesktopRuntime ?? Boolean(process.env.LCODE_PROCESS_LABEL);
  if (isDesktopRuntime) {
    return { userScopeAvailable: true };
  }
  return { userScopeAvailable: false, userScopeReason: "desktop_only" };
}

async function discoverPluginAgents(params: {
  diagnostics: AgentDiagnostic[];
  state: AgentsStateFile;
  reservedNames: Iterable<string>;
  storageOptions?: SubagentStorageOptions;
}): Promise<PluginAgentDiscovery> {
  const storageRoot = await resolveLCodeStorageRoot(params.storageOptions);
  const cliStorageRoot = basename(storageRoot) === "cli" ? storageRoot : join(storageRoot, "cli");
  const pluginConfig = await readPluginConfig(params.storageOptions);
  const records = await readEnabledPluginRecords(join(cliStorageRoot, "plugins"), pluginConfig);
  const parsedAgents: Array<{
    agent: AgentSummary;
    bareName: string;
    pluginName: string;
  }> = [];

  for (const record of records) {
    for (const agentPath of await collectPluginAgentMarkdownPaths(record.installPath)) {
      try {
        const markdown = await readFile(agentPath, "utf-8");
        const parsed = parseSubagentMarkdown({
          content: markdown,
          path: agentPath,
          scope: record.scope === "workspace" ? "workspace" : "user",
        });
        if (parsed.diagnostic) {
          params.diagnostics.push(parsed.diagnostic);
          continue;
        }
        if (parsed.agent) {
          const id = createPluginAgentStateId(record.id, parsed.agent.name);
          parsedAgents.push({
            agent: applyPluginAgentOverrides(
              {
                ...parsed.agent,
                id,
                name: `${record.name}:${parsed.agent.name}`,
                readOnly: true,
                source: "plugin",
                pluginId: record.id,
                pluginName: record.name,
                projectPath: record.scope === "workspace" ? record.projectPath : undefined,
              },
              params.state,
            ),
            bareName: parsed.agent.name,
            pluginName: record.name,
          });
        }
      } catch {
        params.diagnostics.push({
          code: "agent_read_failed",
          message: `Failed to read plugin agent Markdown: ${agentPath}`,
          path: agentPath,
        });
      }
    }
  }

  const reservedNames = new Set([
    ...CORE_BUILT_IN_AGENT_NAME_KEYS,
    ...[...params.reservedNames].map((name) => name.trim().toLowerCase()),
  ]);
  const bareNameCounts = new Map<string, number>();
  for (const parsed of parsedAgents) {
    const key = parsed.bareName.trim().toLowerCase();
    bareNameCounts.set(key, (bareNameCounts.get(key) ?? 0) + 1);
  }

  const profiles: AgentSummary[] = [];
  const runtimeAgents: AgentSummary[] = [];
  for (const parsed of parsedAgents) {
    profiles.push(parsed.agent);
    runtimeAgents.push(parsed.agent);
    const bareKey = parsed.bareName.trim().toLowerCase();
    if (bareNameCounts.get(bareKey) === 1 && !reservedNames.has(bareKey)) {
      runtimeAgents.push({
        ...parsed.agent,
        id: createPluginAgentStateId(`${parsed.agent.id}:alias`, parsed.bareName),
        name: parsed.bareName,
      });
    } else if (reservedNames.has(bareKey)) {
      params.diagnostics.push({
        code: "agent_ambiguous_name",
        message: `Plugin agent bare name conflicts with an existing profile; use ${parsed.pluginName}:${parsed.bareName}`,
        path: parsed.agent.path,
      });
    } else if ((bareNameCounts.get(bareKey) ?? 0) > 1) {
      params.diagnostics.push({
        code: "agent_ambiguous_name",
        message: `Plugin agent bare name is ambiguous; use ${parsed.pluginName}:${parsed.bareName}`,
        path: parsed.agent.path,
      });
    }
  }

  return {
    // 裸名称只是同一插件 agent 的运行时调用别名，不能进入一文件一条的 UI 资源投影。
    profiles: profiles.sort((left, right) => left.name.localeCompare(right.name)),
    runtimeAgents: runtimeAgents.sort((left, right) => left.name.localeCompare(right.name)),
  };
}

async function readPluginConfig(options?: SubagentStorageOptions): Promise<PluginConfigSummary> {
  try {
    const path = join(resolveUserHomeDir(options), ".lcode", "cli", "config.json");
    const parsed = JSON.parse(await readFile(path, "utf-8")) as unknown;
    const plugins = isRecord(parsed) && isRecord(parsed.plugins) ? parsed.plugins : null;
    if (!plugins) return { enabledPlugins: {}, suppressedBuiltins: [] };
    const enabledPlugins: Record<string, boolean> = {};
    if (isRecord(plugins.enabledPlugins)) {
      for (const [k, v] of Object.entries(plugins.enabledPlugins)) {
        if (typeof v === "boolean" && !isRetiredZCodePluginId(k)) enabledPlugins[k] = v;
      }
    }
    const suppressedBuiltins = Array.isArray(plugins.suppressedBuiltins)
      ? plugins.suppressedBuiltins.filter(
          (id): id is string => typeof id === "string" && !isRetiredZCodePluginId(id),
        )
      : [];
    return { enabledPlugins, suppressedBuiltins };
  } catch {
    return { enabledPlugins: {}, suppressedBuiltins: [] };
  }
}

/** 内置插件没有安装记录，只扫描 installed 文件会漏掉；缓存只补缺失身份，不能复活禁用/卸载插件。 */
async function readEnabledPluginRecords(
  pluginStorageRoot: string,
  config: PluginConfigSummary,
): Promise<InstalledPluginRecord[]> {
  const installed = await readInstalledPluginRecords(pluginStorageRoot);
  const records = installed.filter(
    (record) =>
      config.enabledPlugins[record.id] === true &&
      !(
        record.id.endsWith(`@${LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}`) &&
        config.suppressedBuiltins.includes(record.id)
      ),
  );
  const seenIds = new Set(installed.map((record) => record.id));
  for (const cacheRoot of await scanOfficialPluginCacheRoots(pluginStorageRoot)) {
    const id = `${cacheRoot.name}@${LCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}`;
    if (seenIds.has(id) || config.suppressedBuiltins.includes(id)) continue;
    const enabled = config.enabledPlugins[id] ?? DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS.has(id);
    if (!enabled) continue;
    for (const versionRoot of cacheRoot.versionRoots) {
      const manifest = await readPluginManifest(versionRoot);
      if (manifest?.name !== cacheRoot.name) continue;
      records.push({ id, installPath: versionRoot, name: cacheRoot.name, scope: "user" });
      seenIds.add(id);
      break;
    }
  }
  return records;
}

async function readInstalledPluginRecords(
  pluginStorageRoot: string,
): Promise<InstalledPluginRecord[]> {
  try {
    const raw = await readFile(join(pluginStorageRoot, "installed_plugins.json"), "utf-8");
    const parsed = JSON.parse(raw) as InstalledPluginsStateFile;
    if (!Array.isArray(parsed.plugins)) return [];
    return parsed.plugins.filter(isInstalledPluginRecord);
  } catch {
    return [];
  }
}

function isInstalledPluginRecord(value: unknown): value is InstalledPluginRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.installPath === "string" &&
    typeof value.name === "string"
  );
}

async function collectPluginAgentMarkdownPaths(rootPath: string): Promise<string[]> {
  const manifest = await readPluginManifest(rootPath);
  const roots = collectPluginAgentRoots(rootPath, manifest?.agents);
  const paths = await Promise.all(roots.map((root) => collectAgentMarkdownPaths(root)));
  return paths.flat().sort((left, right) => left.localeCompare(right));
}

async function readPluginManifest(rootPath: string): Promise<Record<string, unknown> | null> {
  for (const relativePath of PLUGIN_MANIFEST_PATHS) {
    try {
      const raw = await readFile(join(rootPath, relativePath), "utf-8");
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed)) return parsed;
    } catch {
      // Try the next supported manifest path.
    }
  }
  return null;
}

function collectPluginAgentRoots(rootPath: string, manifestAgents: unknown): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const root = resolve(rootPath);
  const add = (relativePath: string) => {
    const resolved = resolve(root, relativePath.replace(/^\.\//u, ""));
    const relativeToRoot = relative(root, resolved);
    if (relativeToRoot.startsWith("..") || isAbsolute(relativeToRoot)) return;
    if (!seen.has(resolved)) {
      seen.add(resolved);
      roots.push(resolved);
    }
  };
  add("agents");
  if (typeof manifestAgents === "string") add(manifestAgents);
  if (Array.isArray(manifestAgents)) {
    for (const value of manifestAgents) {
      if (typeof value === "string") add(value);
    }
  }
  return roots;
}

function applyPluginAgentOverrides(agent: AgentSummary, state: AgentsStateFile): AgentSummary {
  const override = state.pluginAgentModelSelectionOverrides[agent.id];
  // 插件文件只提供默认值；覆盖替换整份选择，不能混入原模型的档位。
  return {
    ...agent,
    defaultModelSelection: agent.modelSelection,
    ...(override ? { modelSelection: override, modelSelectionOverride: override } : {}),
  };
}

export function createSubagentsService(options?: SubagentsServiceOptions): ISubagentsService & {
  /** Host 启动 Agent 前的一次性存储导入，不暴露为 Renderer RPC。 */
  prepareRuntimeState(): Promise<void>;
} {
  let writeQueue = Promise.resolve();
  const storageOptions: SubagentsServiceOptions = {
    homeDir: options?.homeDir,
  };
  const runSerialized = async <T>(work: () => Promise<T>): Promise<T> => {
    const queued = writeQueue.then(work, work);
    writeQueue = queued.then(
      () => {},
      () => {},
    );
    return queued;
  };
  const mutateState = async (
    updater: (state: AgentsStateFile) => AgentsStateFile | Promise<AgentsStateFile>,
  ): Promise<void> =>
    runSerialized(async () => {
      await mutateAgentStateFile(updater, storageOptions);
    });

  return {
    async prepareRuntimeState() {
      const markdownMigration = await migrateUserSubagentMarkdown(
        await resolveUserSubagentRoot(storageOptions),
      );
      for (const failure of markdownMigration.failures)
        subagentLogger.warn(undefined, "用户 Subagent Markdown 迁移失败，保留原文件", failure);
      const runImport = async () =>
        migrateSubagentStateFile(await resolveSubagentStateFile(storageOptions));
      const queued = writeQueue.then(runImport, runImport);
      writeQueue = queued.catch(() => {});
      await queued;
    },

    async list(params: {
      workspacePath: string;
      workspaceIdentity?: string;
      provider?: LCodeProvider;
      mode?: SubagentsListMode;
    }): Promise<AgentsListResult> {
      const capability = resolveCapabilities(options);
      const mode = params.mode ?? "allRuntimeScopes";
      const diagnostics: AgentDiagnostic[] = [];
      if (capability.userScopeAvailable) {
        const migration = await migrateUserSubagentMarkdown(
          await resolveUserSubagentRoot(storageOptions),
        );
        for (const failure of migration.failures)
          diagnostics.push({
            code: "agent_read_failed",
            message: "Subagent Markdown migration failed; original file preserved",
            path: failure.path,
          });
      }
      const state = await readAgentStateFile(storageOptions);
      const builtInAgents = createBuiltInAgents(state.builtInModelSelectionOverrides);
      const { agents: fileAgents, isolatedNames } = await discoverFileAgents({
        runtimeState: mode === "allRuntimeScopes" ? state : undefined,
        workspaceIdentity: params.workspaceIdentity,
        diagnostics,
        includeUserAgents: capability.userScopeAvailable,
        includeWorkspaceAgents: mode !== "settingsUserOnly",
        storageOptions,
        workspacePath: params.workspacePath,
      });
      const sortedUserAgents = fileAgents
        .filter((agent) => agent.scope === "user")
        .sort((left, right) => left.name.localeCompare(right.name));
      const sortedWorkspaceAgents = fileAgents
        .filter((agent) => agent.scope === "workspace")
        .sort((left, right) => left.name.localeCompare(right.name));
      // 用户页不能读项目 profile，但仍需展示本地插件的只读覆盖入口；不能把两者一并剪掉。
      const pluginAgentDiscovery = await discoverPluginAgents({
        diagnostics,
        state,
        reservedNames: [
          ...isolatedNames,
          ...builtInAgents.map((agent) => agent.name),
          ...sortedUserAgents.map((agent) => agent.name),
          ...sortedWorkspaceAgents.map((agent) => agent.name),
        ],
        storageOptions,
      });
      const userAgentNames = new Set(sortedUserAgents.map((agent) => agent.name.toLowerCase()));
      const visibleBuiltInAgents = builtInAgents.filter(
        (agent) =>
          !isBuiltInSpecialistRoleName(agent.name) || !userAgentNames.has(agent.name.toLowerCase()),
      );
      const discoveredAgents =
        mode === "settingsUserOnly"
          ? [...visibleBuiltInAgents, ...sortedUserAgents]
          : applyRuntimePrecedence([
              ...builtInAgents,
              ...sortedUserAgents,
              ...sortedWorkspaceAgents,
              ...pluginAgentDiscovery.runtimeAgents,
            ]);
      return {
        modelPlans: state.unavailable ? undefined : state.modelPlans,
        ...projectRoleTeams(
          state,
          { ...params, mode },
          discoveredAgents,
          pluginAgentDiscovery.profiles,
          isolatedNames,
        ),
        workflowRoleModelOverrides: state.workflowRoleModelSelectionOverrides,
        autoRoleDelegation: state.autoRoleDelegation,
        capability,
        diagnostics,
      };
    },

    async mutateModelPlan(params: ModelPlanMutation) {
      await mutateState((state) => ({
        ...state,
        modelPlans: updateModelPlanState(state.modelPlans, params),
      }));
    },
    async mutateRoleTeam(params: RoleTeamMutation) {
      await mutateState((state) => updateRoleTeam(state, params));
    },

    async setEnabled(params: { agentId: string; enabled: boolean }): Promise<void> {
      await mutateState((state) => {
        const previous = new Set(state.disabledAgentIds);
        if (params.enabled) previous.delete(params.agentId);
        else previous.add(params.agentId);
        return { ...state, disabledAgentIds: [...previous].sort() };
      });
    },

    async setBuiltInModelOverride(params: BuiltInSubagentModelOverrideParams): Promise<void> {
      if (!isBuiltInSubagentName(params.agentName)) {
        throw new Error(`Invalid built-in subagent name: ${String(params.agentName)}`);
      }
      await mutateState((state) => {
        const builtInModelSelectionOverrides = { ...state.builtInModelSelectionOverrides };
        const modelSelection = normalizeSubagentModelSelection(params.modelSelection);
        if (modelSelection) builtInModelSelectionOverrides[params.agentName] = modelSelection;
        else delete builtInModelSelectionOverrides[params.agentName];
        return { ...state, builtInModelSelectionOverrides };
      });
    },

    async setPluginAgentModelOverride(params: PluginSubagentModelOverrideParams): Promise<void> {
      if (!params.agentId.startsWith("plugin:") || params.agentId.trim() !== params.agentId)
        throw new Error("Invalid plugin subagent identity");
      await mutateState((state) => {
        const overrides = { ...state.pluginAgentModelSelectionOverrides };
        const selection = normalizeSubagentModelSelection(params.modelSelection);
        if (selection) overrides[params.agentId] = selection;
        else delete overrides[params.agentId];
        return { ...state, pluginAgentModelSelectionOverrides: overrides };
      });
    },

    async setWorkflowRoleModelOverride(params: WorkflowRoleModelOverrideParams): Promise<void> {
      if (!WORKFLOW_ROLE_SET.has(params.role)) {
        throw new Error(`Invalid workflow role: ${String(params.role)}`);
      }
      await mutateState((state) => {
        const overrides = { ...state.workflowRoleModelSelectionOverrides };
        const selection = normalizeSubagentModelSelection(params.modelSelection);
        if (selection) overrides[params.role] = selection;
        else delete overrides[params.role];
        return { ...state, workflowRoleModelSelectionOverrides: overrides };
      });
    },

    async setAutoRoleDelegation(params: AutoRoleDelegationParams): Promise<void> {
      await mutateState((state) => ({
        ...state,
        autoRoleDelegation: Boolean(params.enabled),
      }));
    },

    async importRoles(params: ImportRolesParams): Promise<ImportRolesResult> {
      if ((params.scope ?? "user") === "user" && !resolveCapabilities(options).userScopeAvailable)
        throw new Error("User-scoped role import requires desktop runtime");
      return runSerialized(() => importRolesToDisk(params, storageOptions));
    },

    async createAgent(params: AgentCreateParams): Promise<{ agent: AgentSummary }> {
      const normalizedConfig = sanitizeAndValidateSubAgentConfig(params.config);
      assertNotBuiltInName(normalizedConfig.name);

      const scope = params.scope ?? "user";
      if (scope === "user" && !resolveCapabilities(options).userScopeAvailable) {
        throw new Error("User-scoped agent creation requires desktop runtime");
      }

      return runSerialized(async () => {
        const agentDir =
          scope === "workspace"
            ? resolveWorkspaceSubagentRoot(requireWorkspacePath(params.workspacePath))
            : await resolveUserSubagentRoot(storageOptions);
        const filePath = join(
          agentDir,
          roleFileName(normalizedConfig.name, normalizedConfig.isolated),
        );
        await mkdir(agentDir, { recursive: true });
        const existingNames = await collectExistingAgentNamesInDir(agentDir);
        if ((await exists(filePath)) || existingNames.has(normalizedConfig.name.toLowerCase())) {
          throw new Error(`Agent file "${basename(filePath)}" already exists`);
        }

        const content = serializeSubagentMarkdown(normalizedConfig);
        const agent = parseSavedAgent(content, filePath, scope, params.workspacePath);
        // 先验证即将写入的 Markdown 可解析，再以排他原子写落盘，防止 CLI 热读看到半写文件。
        await atomicWriteText(filePath, content, { createOnly: true });
        return { agent };
      });
    },

    async updateAgent(params: AgentUpdateParams): Promise<{ agent: AgentSummary }> {
      const normalizedConfig = sanitizeAndValidateSubAgentConfig(params.config);
      assertNotBuiltInName(normalizedConfig.name);

      const scope = params.scope ?? "user";
      if (scope === "user" && !resolveCapabilities(options).userScopeAvailable) {
        throw new Error("User-scoped agent update requires desktop runtime");
      }

      return runSerialized(async () => {
        const agentDir =
          scope === "workspace"
            ? resolveWorkspaceSubagentRoot(requireWorkspacePath(params.workspacePath))
            : await resolveUserSubagentRoot(storageOptions);
        const wasIsolated = params.oldFilePath
          ? isolatedRoleName(basename(params.oldFilePath)) !== undefined
          : await exists(join(agentDir, roleFileName(normalizedConfig.name, true)));
        const isolated = normalizedConfig.isolated ?? wasIsolated;
        if (!params.oldFilePath && isolated !== wasIsolated)
          throw new Error("Original role path required");
        const filePath = join(agentDir, roleFileName(normalizedConfig.name, isolated));
        await mkdir(agentDir, { recursive: true });

        const samePhysicalFile = params.oldFilePath
          ? await isSameFilePathOnDisk(params.oldFilePath, filePath)
          : false;
        if (params.oldFilePath && !samePhysicalFile && (await exists(filePath))) {
          throw new Error(`Agent file "${basename(filePath)}" already exists`);
        }

        const safeOldFilePath =
          params.oldFilePath && !samePhysicalFile
            ? await assertSafeSubagentFilePathForDelete(params.oldFilePath, [agentDir])
            : undefined;

        const content = serializeSubagentMarkdown(normalizedConfig);
        const agent = parseSavedAgent(content, filePath, scope, params.workspacePath);
        if (
          agent.id !== params.agentId &&
          (await exists(join(agentDir, roleFileName(normalizedConfig.name, !isolated))))
        )
          throw new Error("Role already exists");
        if (safeOldFilePath && agent.id === params.agentId) {
          // 切换隔离时文件后缀改变，旧窗口不得重建已被移动的角色。
          const previous = parseSavedAgent(
            await readFile(safeOldFilePath, "utf8"),
            safeOldFilePath,
            scope,
            params.workspacePath,
          );
          if (previous.id !== agent.id) throw new Error("Role update conflict");
          await atomicWriteText(filePath, content, { createOnly: true });
          try {
            await rm(safeOldFilePath);
          } catch (error) {
            await rm(filePath, { force: true });
            throw error;
          }
          return { agent };
        }
        if (samePhysicalFile && !(await exists(filePath))) throw new Error("Role update conflict");
        if (safeOldFilePath && agent.id !== params.agentId) {
          // 校验原文件与目标，冲突时不覆盖另一窗口的角色。配置提交失败则撤销本次创建的文件。
          let created = false;
          try {
            await mutateAgentStateFile(async (state) => {
              const previous = parseSavedAgent(
                await readFile(safeOldFilePath, "utf8"),
                safeOldFilePath,
                scope,
                params.workspacePath,
              );
              if (previous.id !== params.agentId || (await exists(filePath)))
                throw new Error("Role rename conflict");
              const changed = renameRoleReferences(
                state,
                previous.id,
                agent,
                scope === "workspace"
                  ? params.workspaceIdentity?.trim() || requireWorkspacePath(params.workspacePath)
                  : undefined,
              );
              await atomicWriteText(filePath, content, { createOnly: true });
              created = true;
              return changed;
            }, storageOptions);
          } catch (error) {
            if (created) await rm(filePath, { force: true });
            throw error;
          }
        } else await atomicWriteText(filePath, content);
        if (safeOldFilePath) await rm(safeOldFilePath, { force: true });
        return { agent };
      });
    },

    async deleteAgent(params: AgentDeleteParams): Promise<void> {
      const capability = resolveCapabilities(options);
      if (params.scope === "user" && !capability.userScopeAvailable) {
        throw new Error("User-scoped agent deletion requires desktop runtime");
      }
      await runSerialized(async () => {
        const allowedRoots = await resolveDeleteAllowedRoots({
          scope: params.scope,
          workspacePath: params.workspacePath,
          userScopeAvailable: capability.userScopeAvailable,
          resolveUserRoot: () => resolveUserSubagentRoot(storageOptions),
          resolveWorkspaceRoot: resolveWorkspaceSubagentRoot,
        });
        // 根因：deleteAgent 过去直接对客户端传入的 filePath 执行 rm，存在任意文件删除风险；此处强制校验受控路径。
        const safeFilePath = await assertSafeSubagentFilePathForDelete(
          params.filePath,
          allowedRoots,
          {
            allowAnyWorkspaceAgentsDir: params.scope === undefined && !params.workspacePath?.trim(),
          },
        );
        const userRoot = capability.userScopeAvailable
          ? await resolveUserSubagentRoot(storageOptions)
          : undefined;
        const effectiveScope: "user" | "workspace" =
          params.scope ??
          (params.agentId.startsWith("user:workspace:") ||
          (userRoot && !isPathInsideRoot(userRoot, safeFilePath))
            ? "workspace"
            : "user");
        const parsedBeforeDelete = await readFile(safeFilePath, "utf8")
          .then((text) =>
            parseSubagentFile({ content: text, path: safeFilePath, scope: effectiveScope }),
          )
          .catch(() => undefined);
        const deletedRoleName = (
          parsedBeforeDelete?.agent?.name ??
          isolatedRoleName(basename(safeFilePath)) ??
          basename(safeFilePath).replace(/\.(md|markdown)$/iu, "")
        )
          .trim()
          .toLowerCase();
        await rm(safeFilePath, { force: true });
        const checkRoots = [
          ...(userRoot ? [userRoot] : []),
          ...(effectiveScope === "workspace" && params.workspacePath?.trim()
            ? [resolveWorkspaceSubagentRoot(params.workspacePath.trim())]
            : []),
        ];
        const remainingLists = await Promise.all(checkRoots.map(collectExistingAgentNamesInDir));
        const hasRemainingSameNameRole = remainingLists.some((set) => set.has(deletedRoleName));
        await mutateAgentStateFile(
          (state) =>
            removeDeletedRoleReferences(state, {
              agentId: params.agentId,
              roleName: deletedRoleName,
              scope: effectiveScope,
              workspaceKey:
                params.workspaceIdentity?.trim() || params.workspacePath?.trim() || undefined,
              hasRemainingSameNameRole,
            }),
          storageOptions,
        );
      });
    },
  };
}

function assertNotBuiltInName(name: string): void {
  if (isCoreBuiltInSubagentName(name)) {
    throw new Error(`Agent name "${name.trim()}" is reserved by a built-in agent`);
  }
}

function requireWorkspacePath(workspacePath: string | undefined): string {
  const value = workspacePath?.trim();
  if (!value) throw new Error("Workspace path is required for workspace subagents");
  return value;
}

function parseSavedAgent(
  content: string,
  path: string,
  scope: "user" | "workspace",
  workspacePath?: string,
): AgentSummary {
  const parsed = parseSubagentFile({ content, path, scope });
  if (parsed.diagnostic || !parsed.agent) {
    throw new Error(parsed.diagnostic?.message ?? `Failed to parse saved agent: ${path}`);
  }
  return { ...parsed.agent, projectPath: scope === "workspace" ? workspacePath : undefined };
}
