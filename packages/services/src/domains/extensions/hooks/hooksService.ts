import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type {
  Hook,
  HookEvent,
  SettingsDirectoryLocation,
  SettingsDirectorySource,
} from "@lcode/shared";
import {
  buildWorkspaceHookBundleSnapshot,
  createWorkspaceHookSourceInput,
  readWorkspaceHookProjectSources,
  resolveWorkspaceHookRuntimeRoot,
  workspaceHooksConfigSchema,
  type WorkspaceHookBundleSnapshotData,
  type WorkspaceHookSourceInput,
  type WorkspaceHooksConfig,
} from "@lcode/shared/workspace-hook-discovery";
import { parseWorkspaceHookTrustStoreContent } from "@lcode/shared/workspace-hook-trust-store-file";
import { createServiceLogger, type ServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import {
  getUserCliSettingsDir,
  resolveCliDataBaseDir,
} from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import type { IHooksService } from "./hooks.js";
import { atomicWriteWorkspaceHookConfig } from "./workspaceHookConfigMutation.js";
import { withFileLock } from "@lcode/shared/node";
import { readConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";
import {
  fromLegacyHooksConfig,
  fromProjectSnapshot,
  fromUserLCodeSource,
  resolveNextRootEnabled,
  toLCodeHooksEvents,
  type LegacyHooksConfig,
} from "./workspaceHookSettingsModel.js";

const SETTINGS_FILE = "settings.json";
const LCODE_CONFIG_FILE = "config.json";
const HOOK_EVENTS: readonly HookEvent[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
];

interface LCodeConfigFile {
  hooks?: WorkspaceHooksConfig;
  [key: string]: unknown;
}

function getRootDir(source: SettingsDirectorySource, workspacePath?: string): string {
  if (source === "zcode") {
    // 修复依据：用户级配置根统一遵循 resolveCliDataBaseDir（支持 LCODE_DATA_BASE_DIR 与 setDataBaseDir）。
    return workspacePath ? join(workspacePath, ".lcode") : getUserCliSettingsDir();
  }
  const baseDir = workspacePath ?? resolveCliDataBaseDir();
  return join(baseDir, source === "agents" ? ".agents" : ".claude");
}

function getConfigPath(source: SettingsDirectorySource, workspacePath?: string): string {
  return join(
    getRootDir(source, workspacePath),
    source === "zcode" ? LCODE_CONFIG_FILE : SETTINGS_FILE,
  );
}

function buildLocation(
  source: SettingsDirectorySource,
  workspacePath?: string,
): SettingsDirectoryLocation {
  return {
    source,
    scope: workspacePath ? "project" : "user",
    directoryPath: getRootDir(source, workspacePath),
    ...(workspacePath ? { projectPath: workspacePath } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHookEvent(value: string): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value);
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    if (!existsSync(filePath)) return null;
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function readUserLCodeSource(): Promise<WorkspaceHookSourceInput | undefined> {
  const path = getConfigPath("zcode");
  const config = await readJsonFile<Record<string, unknown>>(path);
  const parsed = workspaceHooksConfigSchema.safeParse(config?.hooks);
  if (!parsed.success) return undefined;
  return {
    ...createWorkspaceHookSourceInput({
      path,
      workingDirectory: resolveCliDataBaseDir(),
      hooks: parsed.data,
      discoveryOrder: 0,
      explicitProjectConfig: true,
    }),
    editable: true,
  };
}

async function loadLegacyHooksFromLocation(
  source: "agents" | "claude",
  workspacePath?: string,
): Promise<Hook[]> {
  return fromLegacyHooksConfig({
    legacyConfig: await readJsonFile<LegacyHooksConfig>(getConfigPath(source, workspacePath)),
    location: buildLocation(source, workspacePath),
    isHookEvent,
  });
}

/**
 * 读取持久化 workspace hook trust digest 集合。
 *
 * 整个函数不能包在 `try { ... } catch { return new Set(); }` 里：
 * 文件损坏/不可读与「无 trust 记录」无法区分且零诊断。根因：trust store 读取失败被
 * 吞掉后，调用方只能把所有 hook 标记为 `pending_trust`（"需要审核"），而 Runtime 侧
 * 对 trust store 损坏显式检测并以 `blocked_untrusted` 硬拦截——用户看到一条审核入口
 * 但无论怎样审批，Runtime 都不会放行。此为展示/运行时分歧（两侧均 fail-closed）。
 *
 * 手写的局部字段校验（isRecord + digest 正则）与 runtime/adapters
 * 使用的完整 strict schema 结论不一致——"JSON 合法但结构非法"（缺 schemaVersion、
 * 非法 decision、非法时间戳、未知字段等）的文件会被本层当作部分可信，runtime 却判
 * corrupt 全部阻断，UI 展示"已信任"而 Hook 永不执行。信任存储是权限边界，所有消费
 * 者必须对同一文件得出同一结论：改用 shared 的
 * parseWorkspaceHookTrustStoreContent（contracts schema 的单一权威下沉实现），
 * 任何 parse 失败一律 corrupt + fail-closed，不返回任何部分 digest。
 *
 * 注意：存储目录解析（storage.dir 的 ~/、相对路径处理）与 Runtime 侧
 * resolveWorkspaceHookTrustStorePath（adapters）逻辑等价但各自内联——架构上 services
 * 不应反向依赖 adapters，统一需下沉到 shared 层，此处仅记录该重复。
 */
async function readPersistentWorkspaceHookTrustDigests(
  workspaceIdentity: string,
  logger: ServiceLogger,
): Promise<{ digests: Set<string>; corrupt: boolean }> {
  const userConfig = (await readJsonFile<Record<string, unknown>>(getConfigPath("zcode"))) ?? {};
  const storage = isRecord(userConfig.storage) ? userConfig.storage : {};
  const configured = typeof storage.dir === "string" ? storage.dir.trim() : "";
  const dataBaseDir = resolveCliDataBaseDir();
  const storageRoot = configured
    ? configured.startsWith("~/")
      ? join(dataBaseDir, configured.slice(2))
      : isAbsolute(configured)
        ? resolve(configured)
        : resolve(dataBaseDir, configured)
    : join(dataBaseDir, ".lcode");
  const trustFilePath = join(storageRoot, "security", "workspace-hook-trust-v1.json");

  // 异步读取 + ENOENT 区分：不用 existsSync 预检——同步调用会阻塞服务
  // 线程，且「检查→读取」之间存在 TOCTOU 窗口；readFile 的 ENOENT 本身就是
  // 权威的"文件不存在"信号。
  let content: string;
  try {
    content = await readFile(trustFilePath, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      // 文件不存在 ⇒ 合理无记录，返回空集且不标记 corrupt。
      return { digests: new Set<string>(), corrupt: false };
    }
    // services 层曾直接 console.warn，无法进入统一服务日志文件，也无法在
    // 测试中注入 sink。改用可注入 ServiceLogger；此为低频可恢复降级，使用 warn。
    logger.warn(
      undefined,
      "Workspace Hook Trust store 不可读，已 fail-closed 忽略全部持久信任记录",
      {
        path: trustFilePath,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return { digests: new Set<string>(), corrupt: true };
  }

  // JSON 语法错误与 schema 校验失败统一判 corrupt（与 runtime/adapters 同判）。
  const parsedStore = parseWorkspaceHookTrustStoreContent(content);
  if (parsedStore.status === "invalid") {
    logger.warn(
      undefined,
      "Workspace Hook Trust store 结构不符合 schema，已 fail-closed 忽略全部持久信任记录",
      { path: trustFilePath },
    );
    return { digests: new Set<string>(), corrupt: true };
  }

  const digests = new Set<string>(
    parsedStore.file.records
      .filter((record) => record.workspaceIdentity === workspaceIdentity)
      .map((record) => record.hookDeclarationDigest),
  );
  return { digests, corrupt: false };
}

async function loadHooksImpl(
  params: {
    workspaceIdentity?: string;
    workspacePath?: string;
  },
  logger: ServiceLogger,
): Promise<{
  hooks: Hook[];
  hooksEnabled: boolean;
  workspaceHookSnapshot?: WorkspaceHookBundleSnapshotData;
  trustStoreCorrupt?: boolean;
}> {
  const trimmedWorkspacePath = params.workspacePath?.trim();
  const workspacePath = trimmedWorkspacePath ? resolve(trimmedWorkspacePath) : undefined;
  const workspaceIdentity = params.workspaceIdentity?.trim() || workspacePath || "";
  const [projectDiscovery, userSource] = await Promise.all([
    workspacePath
      ? readWorkspaceHookProjectSources({ workingDirectory: workspacePath })
      : Promise.resolve({ sources: [] as WorkspaceHookSourceInput[], errors: [] }),
    readUserLCodeSource(),
  ]);
  const projectSources = projectDiscovery.sources;
  const projectRuntimeRoot = resolveWorkspaceHookRuntimeRoot([
    userSource?.hooks,
    ...projectSources.map((source) => source.hooks),
  ]);
  // 修复依据：用户级 hooks 的有效根启用态必须只依据用户配置本身，不能被某个项目 .lcode/config.json 的 hooks.enabled=false 遮蔽。
  const userRuntimeRoot = resolveWorkspaceHookRuntimeRoot([userSource?.hooks]);
  const workspaceHookSnapshot =
    workspacePath && projectSources.length > 0
      ? buildWorkspaceHookBundleSnapshot({
          workspaceIdentity,
          workspacePath,
          sources: projectSources,
          runtimeRoot: projectRuntimeRoot,
        })
      : undefined;
  const persistentTrust = workspacePath
    ? await readPersistentWorkspaceHookTrustDigests(workspaceIdentity, logger)
    : { digests: new Set<string>(), corrupt: false };
  const persistentTrustedDigests = persistentTrust.digests;
  const hooks = [
    ...(workspacePath
      ? [
          ...fromProjectSnapshot({
            sources: projectSources,
            snapshot: workspaceHookSnapshot,
            workspaceIdentity,
            workspacePath,
            persistentTrustedDigests,
          }),
          ...(await loadLegacyHooksFromLocation("agents", workspacePath)),
          ...(await loadLegacyHooksFromLocation("claude", workspacePath)),
        ]
      : []),
    ...fromUserLCodeSource({
      source: userSource,
      runtimeRoot: userRuntimeRoot,
      workspacePath: workspacePath ?? resolveCliDataBaseDir(),
      location: buildLocation("zcode"),
    }),
    ...(await loadLegacyHooksFromLocation("agents")),
    ...(await loadLegacyHooksFromLocation("claude")),
  ];
  return {
    hooks,
    hooksEnabled: hooks.some((hook) => hook.enabled),
    ...(workspaceHookSnapshot ? { workspaceHookSnapshot } : {}),
    ...(persistentTrust.corrupt ? { trustStoreCorrupt: true } : {}),
  };
}

async function writeLCodeHooksConfig(
  workspacePath: string | undefined,
  hooks: Hook[],
): Promise<void> {
  const configPath = getConfigPath("zcode", workspacePath);
  // 审核开关和批量保存与其他设置共用配置文件，必须在同一把锁内读取并保留最新字段。
  await withFileLock(configPath, async () => {
    const existingConfig = (await readConfigDocument(configPath)) as LCodeConfigFile;
    const enabled = resolveNextRootEnabled(existingConfig.hooks?.enabled, hooks);
    const rootEnabledFlippedToTrue = existingConfig.hooks?.enabled === false && enabled === true;
    const nextHooksSection = {
      ...existingConfig.hooks,
      ...(enabled !== undefined ? { enabled } : {}),
      events: toLCodeHooksEvents(hooks, { rootEnabledFlippedToTrue }),
    };
    // 修复依据：落盘前按 workspaceHooksConfigSchema 严格校验，阻止非法 timeout/custom 字段写坏 config.json。
    const validated = workspaceHooksConfigSchema.safeParse(nextHooksSection);
    if (!validated.success) {
      const issue = validated.error.issues[0];
      const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
      throw new Error(`Invalid hook configuration: ${path}${issue?.message ?? "schema mismatch"}`);
    }
    await atomicWriteWorkspaceHookConfig(configPath, {
      ...existingConfig,
      hooks: nextHooksSection,
    });
  });
}

async function saveHooksImpl(params: {
  workspaceIdentity?: string;
  workspacePath?: string;
  hooks: Hook[];
}): Promise<void> {
  const trimmedWorkspacePath = params.workspacePath?.trim();
  const resolvedWorkspacePath = trimmedWorkspacePath ? resolve(trimmedWorkspacePath) : undefined;
  const currentProjectConfigPath = resolvedWorkspacePath
    ? resolve(resolvedWorkspacePath, ".lcode", "config.json")
    : undefined;
  const userHooks = params.hooks.filter(
    (hook) =>
      hook.editable !== false &&
      (!hook.location || (hook.location.source === "zcode" && hook.location.scope === "user")),
  );
  const projectHooks = resolvedWorkspacePath
    ? params.hooks.filter(
        (hook) =>
          hook.editable !== false &&
          hook.location?.source === "zcode" &&
          hook.location.scope === "project" &&
          (!hook.configuredState ||
            resolve(hook.configuredState.sourcePath) === currentProjectConfigPath),
      )
    : [];
  const userConfigPath = getConfigPath("zcode");
  // 修复依据：仅当目标作用域实际存在待写入 hook 或配置文件已存在时才落盘，
  // 防止保存用户级 hook 时在干净 git 仓库中凭空创建未跟踪的 .lcode/config.json。
  if (userHooks.length > 0 || existsSync(userConfigPath)) {
    await writeLCodeHooksConfig(undefined, userHooks);
  }
  if (
    resolvedWorkspacePath &&
    currentProjectConfigPath &&
    (projectHooks.length > 0 || existsSync(currentProjectConfigPath))
  ) {
    await writeLCodeHooksConfig(resolvedWorkspacePath, projectHooks);
  }
}

export function createHooksService(
  options: {
    logger?: ServiceLogger;
    grantWorkspaceHookTrust?: NonNullable<IHooksService["grantWorkspaceHookTrust"]>;
  } = {},
): IHooksService {
  const logger = options.logger ?? createServiceLogger("hooks-service");
  return {
    loadHooks: (params) => loadHooksImpl(params, logger),
    saveHooks: saveHooksImpl,
    ...(options.grantWorkspaceHookTrust
      ? { grantWorkspaceHookTrust: options.grantWorkspaceHookTrust }
      : {}),
  };
}
