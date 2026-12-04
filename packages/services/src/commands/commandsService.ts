/* eslint-disable max-lines -- commandsService 需要集中处理目录来源优先级、读写和命令解析，拆分会削弱读取顺序的一致性 */
import { access, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { readConfigDocument, updateConfigDocument } from "../remote-sync/configDocument.js";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  LCODE_COMMAND_AGENT_SOURCE,
  LCODE_COMMAND_AGENT_SOURCES,
  type CommandAgentSource,
  type CommandCreateParams,
  type CommandDeleteParams,
  type CommandConfig,
  type CommandSetEnabledParams,
  type CommandUpdateParams,
  type CommandsListResult,
  type PluginCommand,
  type SettingsDirectoryLocation,
  type SettingsDirectorySource,
  type UserCommand,
  type LCodeCommand,
} from "@lcode/shared";
import type { ICommandsService } from "./commands.js";
import { CommandFileParser, type CommandFileFormat } from "./commandFileParser.js";
import {
  collectWorkspaceCliConfigPaths,
  discoverEnabledPluginsForWorkspace,
  getUserCliConfigPath,
  normalizeConfigFilePathKey,
  parseManifestPathList,
  resolveInsidePluginRoot,
} from "#src/plugins/pluginConfigDiscovery.js";

function resolveUserHomeDir() {
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

interface CommandAgentSourceDescriptor {
  agentSource: CommandAgentSource;
  directorySource: SettingsDirectorySource;
  userDirectorySegments: readonly string[];
  workspaceDirectorySegments: readonly string[];
  fileExtension: ".md" | ".toml";
  format: CommandFileFormat;
  namespaceSeparator: "/" | ":";
  supportsArgumentHint: boolean;
}

const DEFAULT_COMMAND_AGENT_SOURCE: CommandAgentSource = LCODE_COMMAND_AGENT_SOURCE;
const COMMAND_AGENT_SOURCE_ORDER: readonly CommandAgentSource[] = LCODE_COMMAND_AGENT_SOURCES;
const ENABLE_OVERRIDE_KEY = "enable";
const LCODE_COMMAND_DESCRIPTOR: CommandAgentSourceDescriptor = {
  agentSource: "lcodeAgent",
  directorySource: "zcode",
  userDirectorySegments: [".lcode", "commands"],
  workspaceDirectorySegments: [".lcode", "commands"],
  fileExtension: ".md",
  format: "markdown",
  // 修复依据：与 CLI NodeCustomCommandAdapter 一致，嵌套子目录命令使用 `:` 作为命名空间分隔符。
  namespaceSeparator: ":",
  supportsArgumentHint: true,
};

const COMMAND_AGENT_SOURCE_DESCRIPTORS: Record<CommandAgentSource, CommandAgentSourceDescriptor> = {
  lcodeAgent: LCODE_COMMAND_DESCRIPTOR,
};

const COMMAND_DIRECTORY_SOURCE_DESCRIPTORS: readonly CommandAgentSourceDescriptor[] = [
  LCODE_COMMAND_DESCRIPTOR,
  {
    ...LCODE_COMMAND_DESCRIPTOR,
    directorySource: "agents",
    userDirectorySegments: [".agents", "commands"],
    workspaceDirectorySegments: [".agents", "commands"],
  },
];

function getCommandSourceDescriptor(
  agentSource: CommandAgentSource = DEFAULT_COMMAND_AGENT_SOURCE,
): CommandAgentSourceDescriptor {
  return COMMAND_AGENT_SOURCE_DESCRIPTORS[agentSource];
}

function getUserCommandsRoot(agentSource?: CommandAgentSource): string {
  const descriptor = getCommandSourceDescriptor(agentSource);
  return join(resolveUserHomeDir(), ...descriptor.userDirectorySegments);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUserCliConfig(): Promise<Record<string, unknown>> {
  return readConfigDocument(getUserCliConfigPath());
}

function readCommandEnabledOverrides(config: Record<string, unknown>): Map<string, boolean> {
  const commandConfig = config.command;
  const overrides = new Map<string, boolean>();
  if (!isRecord(commandConfig)) {
    return overrides;
  }

  for (const [filePath, entry] of Object.entries(commandConfig)) {
    if (isRecord(entry) && typeof entry[ENABLE_OVERRIDE_KEY] === "boolean") {
      overrides.set(normalizeConfigFilePathKey(filePath), entry[ENABLE_OVERRIDE_KEY]);
    }
  }
  return overrides;
}

async function readEffectiveCommandEnabledOverrides(
  workspacePath?: string,
): Promise<Map<string, boolean>> {
  const overrides = readCommandEnabledOverrides(await readUserCliConfig());
  if (!workspacePath) return overrides;
  for (const configPath of await collectWorkspaceCliConfigPaths(workspacePath)) {
    const projectOverrides = readCommandEnabledOverrides(await readConfigDocument(configPath));
    for (const [key, enabled] of projectOverrides.entries()) {
      overrides.set(key, enabled);
    }
  }
  return overrides;
}

function getCommandEnabled(filePath: string, overrides: ReadonlyMap<string, boolean>): boolean {
  return overrides.get(normalizeConfigFilePathKey(filePath)) ?? true;
}

function setCommandEnabledOverride(
  config: Record<string, unknown>,
  filePath: string,
  enabled: boolean,
): Record<string, unknown> {
  const commandConfig = isRecord(config.command) ? { ...config.command } : {};
  const normalizedTarget = normalizeConfigFilePathKey(filePath);
  for (const existingKey of Object.keys(commandConfig)) {
    if (normalizeConfigFilePathKey(existingKey) === normalizedTarget) {
      delete commandConfig[existingKey];
    }
  }

  if (!enabled) {
    commandConfig[filePath] = { [ENABLE_OVERRIDE_KEY]: false };
  }

  const nextConfig: Record<string, unknown> = { ...config };
  if (Object.keys(commandConfig).length > 0) {
    nextConfig.command = commandConfig;
  } else {
    delete nextConfig.command;
  }
  return nextConfig;
}

interface PluginCommandRootDescriptor {
  pluginEnabled: boolean;
  pluginMarketplace: string;
  pluginName: string;
  rootPath: string;
}

function resolvePluginCommandRoots(params: {
  manifest: Record<string, unknown>;
  rootPath: string;
}): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const addRoot = (candidate: string | null) => {
    if (!candidate || !existsSync(candidate)) return;
    const key = normalizeConfigFilePathKey(candidate);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(candidate);
  };
  // 修复依据：与 CLI plugin-roots 一致，默认 commands/ 与 manifest.commands 显式声明并存，
  // 避免插件声明额外命令路径时遗漏默认 commands/ 目录。
  addRoot(join(params.rootPath, "commands"));
  for (const rawPath of parseManifestPathList(params.manifest.commands)) {
    addRoot(resolveInsidePluginRoot(params.rootPath, rawPath));
  }
  return roots;
}

async function resolvePluginCommandRootDescriptors(
  workspacePath?: string,
): Promise<PluginCommandRootDescriptor[]> {
  const discovered = await discoverEnabledPluginsForWorkspace(workspacePath);
  const descriptors: PluginCommandRootDescriptor[] = [];

  for (const plugin of discovered) {
    for (const rootPath of resolvePluginCommandRoots({
      manifest: plugin.manifest,
      rootPath: plugin.rootPath,
    })) {
      descriptors.push({
        pluginEnabled: plugin.enabled,
        pluginMarketplace: plugin.marketplace,
        pluginName: plugin.name,
        rootPath,
      });
    }
  }

  return descriptors;
}

function isAllowedCommandFilePath(filePath: string): boolean {
  if (!filePath || !isAbsolute(filePath)) return false;
  const resolved = resolve(filePath);
  const normalized = normalizeConfigFilePathKey(resolved).toLowerCase();
  if (!normalized.endsWith(LCODE_COMMAND_DESCRIPTOR.fileExtension)) {
    return false;
  }
  return normalized.includes("/.lcode/commands/") || normalized.includes("/.agents/commands/");
}

function getUserCommandsRootForDescriptor(descriptor: CommandAgentSourceDescriptor): string {
  return join(resolveUserHomeDir(), ...descriptor.userDirectorySegments);
}

function getCommandsRootForStorage(params: {
  descriptor: CommandAgentSourceDescriptor;
  storageLevel?: "user" | "project";
  workspacePath?: string;
}): {
  commandsRoot: string;
  scope: UserCommand["scope"];
  projectPath?: string;
} {
  if (params.storageLevel === "project") {
    if (!params.workspacePath) {
      throw new Error("Missing workspace path for project command");
    }
    return {
      commandsRoot: join(params.workspacePath, ...params.descriptor.workspaceDirectorySegments),
      scope: "project",
      projectPath: params.workspacePath,
    };
  }

  return {
    commandsRoot: getUserCommandsRootForDescriptor(params.descriptor),
    scope: "global",
  };
}

function getLocationScope(scope: UserCommand["scope"]): SettingsDirectoryLocation["scope"] {
  return scope === "project" ? "project" : "user";
}

function buildCommandLocation(params: {
  descriptor: CommandAgentSourceDescriptor;
  commandsRoot: string;
  scope: UserCommand["scope"];
  projectPath?: string;
}): SettingsDirectoryLocation {
  return {
    source: params.descriptor.directorySource,
    scope: getLocationScope(params.scope),
    directoryPath: params.commandsRoot,
    ...(params.projectPath ? { projectPath: params.projectPath } : {}),
  };
}

// ============================================================================
// CommandsService 实现
// ============================================================================

interface CommandsServiceOptions {
  isDesktopRuntime?: boolean;
}

function getCommandName(
  rootDir: string,
  filePath: string,
  descriptor: CommandAgentSourceDescriptor,
): string {
  const relativePath = relative(rootDir, filePath);
  const extensionPattern = new RegExp(`${descriptor.fileExtension.replace(".", "\\.")}$`, "i");
  const withoutExtension = relativePath.replace(extensionPattern, "");
  return `/${withoutExtension
    .split(/[\\/]+/)
    .filter(Boolean)
    .join(descriptor.namespaceSeparator)}`;
}

function getCommandFileName(config: CommandConfig, agentSource: CommandAgentSource): string {
  const descriptor = getCommandSourceDescriptor(agentSource);
  const rawName = config.name.replace(/^\//, "");
  const relativeName = descriptor.namespaceSeparator === ":" ? rawName.replace(/:/g, "/") : rawName;
  return `${relativeName}${descriptor.fileExtension}`;
}

function getWritableCommandConfig(
  config: CommandConfig,
  descriptor: CommandAgentSourceDescriptor,
): CommandConfig {
  return descriptor.supportsArgumentHint ? config : { ...config, argumentHint: undefined };
}

function getCommandAgentSources(agentSource?: CommandAgentSource): readonly CommandAgentSource[] {
  return agentSource ? [agentSource] : COMMAND_AGENT_SOURCE_ORDER;
}

function buildCommandId(
  agentSource: CommandAgentSource,
  scope: UserCommand["scope"],
  name: string,
  location: SettingsDirectoryLocation,
): string {
  return `${agentSource}:${location.source}:${scope}:${name}`;
}

export function createCommandsService(_options?: CommandsServiceOptions): ICommandsService {
  async function list(params: {
    agentSource?: CommandAgentSource;
    workspacePath?: string;
    workspaceIdentity?: string;
  }): Promise<CommandsListResult> {
    const userCommands: UserCommand[] = [];
    const agentSources = getCommandAgentSources(params.agentSource);
    const enabledOverrides = await readEffectiveCommandEnabledOverrides(params.workspacePath);

    // LCode Agent 需要先合并所有 workspace 目录，再合并所有 user 目录；
    // 按每个目录交错读取 project/user 会让 user .lcode 抢在 workspace .agents 前面。
    for (const agentSource of agentSources) {
      const descriptors =
        agentSource === LCODE_COMMAND_AGENT_SOURCE
          ? COMMAND_DIRECTORY_SOURCE_DESCRIPTORS
          : [getCommandSourceDescriptor(agentSource)];

      if (params.workspacePath) {
        const workspacePath = params.workspacePath;
        await discoverCommandsFromDirectorySources({
          descriptors,
          commandsRootForDescriptor: (descriptor) =>
            join(workspacePath, ...descriptor.workspaceDirectorySegments),
          commands: userCommands,
          enabledOverrides,
          projectPath: workspacePath,
          scope: "project",
        });
      }

      await discoverCommandsFromDirectorySources({
        descriptors,
        commandsRootForDescriptor: getUserCommandsRootForDescriptor,
        commands: userCommands,
        enabledOverrides,
        scope: "global",
      });
    }

    const dedupedUserCommands = dedupeCommandsByScopeAndName(userCommands);
    const pluginCommands =
      !params.agentSource || params.agentSource === LCODE_COMMAND_AGENT_SOURCE
        ? await discoverPluginCommands(enabledOverrides, params.workspacePath)
        : [];

    return {
      commands: [...dedupedUserCommands, ...pluginCommands] as LCodeCommand[],
      userCommands: dedupedUserCommands,
      pluginCommands,
      capability: { userScopeAvailable: true },
    };
  }

  async function writeCommandFile(params: CommandCreateParams): Promise<{ command: UserCommand }> {
    const agentSource = params.agentSource ?? DEFAULT_COMMAND_AGENT_SOURCE;
    const descriptor = getCommandSourceDescriptor(agentSource);
    const target = getCommandsRootForStorage({
      descriptor,
      storageLevel: params.storageLevel,
      workspacePath: params.workspacePath,
    });
    const { commandsRoot } = target;
    const fileName = getCommandFileName(params.config, agentSource);
    const filePath = resolveInsidePluginRoot(commandsRoot, fileName);
    if (!filePath) {
      throw new Error(`Invalid command file path: ${fileName}`);
    }
    await mkdir(dirname(filePath), { recursive: true });

    // 检查文件是否已存在
    try {
      await access(filePath);
      throw new Error(`Command file already exists: ${fileName}`);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== "ENOENT") {
        throw error;
      }
    }

    const content = CommandFileParser.generateCommandFileContent(
      getWritableCommandConfig(params.config, descriptor),
      descriptor.format,
    );
    await writeFile(filePath, content, "utf-8");
    await updateConfigDocument(getUserCliConfigPath(), (current) =>
      setCommandEnabledOverride(current, filePath, true),
    );

    const parsed = CommandFileParser.parseCommandFile(content, filePath, descriptor.format);
    if (!parsed) {
      throw new Error("Failed to parse written command file");
    }
    const name = getCommandName(commandsRoot, filePath, descriptor);

    const location = buildCommandLocation({
      descriptor,
      commandsRoot,
      scope: target.scope,
      ...(target.projectPath ? { projectPath: target.projectPath } : {}),
    });
    const command: UserCommand = {
      ...parsed,
      name,
      agentSource,
      location,
      id: buildCommandId(agentSource, target.scope, name, location),
      source: "user",
      enabled: true,
      scope: target.scope,
      ...(target.projectPath ? { projectPath: target.projectPath } : {}),
    };

    return { command };
  }

  async function updateCommandFile(params: CommandUpdateParams): Promise<{ command: UserCommand }> {
    const agentSource = params.agentSource ?? DEFAULT_COMMAND_AGENT_SOURCE;
    const descriptor = getCommandSourceDescriptor(agentSource);
    const target = getCommandsRootForStorage({
      descriptor,
      storageLevel: params.storageLevel,
      workspacePath: params.workspacePath,
    });
    const { commandsRoot } = target;
    const newFileName = getCommandFileName(params.config, agentSource);
    const newFilePath = resolveInsidePluginRoot(commandsRoot, newFileName);
    if (!newFilePath) {
      throw new Error(`Invalid command file path: ${newFileName}`);
    }
    if (params.oldFilePath && !isAllowedCommandFilePath(params.oldFilePath)) {
      throw new Error(
        `Refusing to update command outside commands directory: ${params.oldFilePath}`,
      );
    }
    const existingContent = params.oldFilePath
      ? await readFile(params.oldFilePath, "utf-8").catch(() => undefined)
      : undefined;

    const samePath =
      Boolean(params.oldFilePath) &&
      normalizeConfigFilePathKey(resolve(params.oldFilePath!)) ===
        normalizeConfigFilePathKey(resolve(newFilePath));
    const sameCaseInsensitivePath =
      Boolean(params.oldFilePath) &&
      normalizeConfigFilePathKey(resolve(params.oldFilePath!)).toLowerCase() ===
        normalizeConfigFilePathKey(resolve(newFilePath)).toLowerCase();

    // 修复依据：改名时先检查新文件冲突、再写新文件、最后才删除旧文件，
    // 防止目标文件已存在或写入失败时把原有命令文件误删造成数据丢失。
    if (!sameCaseInsensitivePath) {
      try {
        await access(newFilePath);
        throw new Error(`Command file already exists: ${newFileName}`);
      } catch (error) {
        const err = error as NodeJS.ErrnoException;
        if (err.code !== "ENOENT") {
          throw error;
        }
      }
    }

    const content = CommandFileParser.generateCommandFileContent(
      getWritableCommandConfig(params.config, descriptor),
      descriptor.format,
      existingContent,
    );
    await mkdir(dirname(newFilePath), { recursive: true });
    await writeFile(newFilePath, content, "utf-8");

    const previousPath = params.oldFilePath;
    if (previousPath && !samePath && !sameCaseInsensitivePath) {
      try {
        await rm(previousPath);
      } catch {
        // 旧文件可能已被移除，忽略删除失败（ENOENT 属正常情况）。
      }
    }

    if (previousPath && !samePath) {
      // 禁用状态按命令文件路径存放；编辑命令改名会换文件路径，必须迁移 override，
      // 否则用户刚禁用的命令会因为改名重新启用。
      await updateConfigDocument(getUserCliConfigPath(), (current) => {
        const enabled = readCommandEnabledOverrides(current).get(
          normalizeConfigFilePathKey(previousPath),
        );
        if (enabled === undefined) return;
        return setCommandEnabledOverride(
          setCommandEnabledOverride(current, previousPath, true),
          newFilePath,
          enabled,
        );
      });
    }

    const parsed = CommandFileParser.parseCommandFile(content, newFilePath, descriptor.format);
    if (!parsed) {
      throw new Error("Failed to parse written command file");
    }
    const name = getCommandName(commandsRoot, newFilePath, descriptor);

    const location = buildCommandLocation({
      descriptor,
      commandsRoot,
      scope: target.scope,
      ...(target.projectPath ? { projectPath: target.projectPath } : {}),
    });
    const command: UserCommand = {
      ...parsed,
      name,
      agentSource,
      location,
      id: buildCommandId(agentSource, target.scope, name, location),
      source: "user",
      enabled: getCommandEnabled(
        newFilePath,
        await readEffectiveCommandEnabledOverrides(params.workspacePath),
      ),
      scope: target.scope,
      ...(target.projectPath ? { projectPath: target.projectPath } : {}),
    };

    return { command };
  }

  async function deleteCommandFile(params: CommandDeleteParams): Promise<void> {
    if (!isAllowedCommandFilePath(params.filePath)) {
      throw new Error(`Refusing to delete file outside commands directory: ${params.filePath}`);
    }
    try {
      await rm(params.filePath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        // 文件不存在，当作成功
      } else {
        throw error;
      }
    }
    await updateConfigDocument(getUserCliConfigPath(), (current) =>
      setCommandEnabledOverride(current, params.filePath, true),
    );
  }

  async function setCommandEnabled(params: CommandSetEnabledParams): Promise<void> {
    await updateConfigDocument(getUserCliConfigPath(), (current) =>
      setCommandEnabledOverride(current, params.filePath, params.enabled),
    );
  }

  async function getPrimaryUserCommandsDirectory(params?: {
    agentSource?: CommandAgentSource;
  }): Promise<{ path: string }> {
    const path = getUserCommandsRoot(params?.agentSource);
    // open-in-file-manager 在 Windows 上不能可靠打开不存在的路径，
    // 这里先确保命令目录落盘，再把路径交给系统文件管理器。
    await mkdir(path, { recursive: true });
    return { path };
  }

  return {
    list,
    writeCommandFile,
    updateCommandFile,
    deleteCommandFile,
    setCommandEnabled,
    getPrimaryUserCommandsDirectory,
  };
}

function dedupeCommandsByScopeAndName(commands: UserCommand[]): UserCommand[] {
  // 修复依据：project 与 global 作用域分别去重，避免工作区同名命令遮蔽用户级命令导致
  // 切到“用户”作用域后看不到自己的 ~/.lcode/commands/<name>.md。
  const selected = new Map<string, UserCommand>();
  for (const command of commands) {
    const key = `${command.scope}:${command.name.toLowerCase()}`;
    if (!selected.has(key)) {
      selected.set(key, command);
    }
  }
  return Array.from(selected.values());
}

function buildPluginCommandId(params: {
  filePath: string;
  name: string;
  pluginMarketplace: string;
  pluginName: string;
}): string {
  return `plugin:${params.pluginMarketplace}:${params.pluginName}:${params.name}:${params.filePath}`;
}

async function discoverPluginCommands(
  enabledOverrides: ReadonlyMap<string, boolean>,
  workspacePath?: string,
): Promise<PluginCommand[]> {
  const rootDescriptors = await resolvePluginCommandRootDescriptors(workspacePath);
  const commands: PluginCommand[] = [];
  const seenFilePaths = new Set<string>();
  for (const descriptor of rootDescriptors) {
    const visitedDirs = new Set<string>();
    const rootReal = await realpath(descriptor.rootPath).catch(() => resolve(descriptor.rootPath));
    visitedDirs.add(normalizeConfigFilePathKey(rootReal));
    await discoverPluginCommandsRecursive(descriptor.rootPath, descriptor.rootPath, commands, {
      descriptor,
      enabledOverrides,
      seenFilePaths,
      visitedDirs,
    });
  }
  return commands.sort((left, right) => left.name.localeCompare(right.name));
}

// ============================================================================
// 辅助函数
// ============================================================================

async function discoverPluginCommandsRecursive(
  rootDir: string,
  currentDir: string,
  commands: PluginCommand[],
  options: {
    descriptor: PluginCommandRootDescriptor;
    enabledOverrides: ReadonlyMap<string, boolean>;
    seenFilePaths: Set<string>;
    visitedDirs: Set<string>;
  },
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(currentDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.startsWith(".")) {
      continue;
    }

    const fullPath = join(currentDir, entry);
    let isDir = false;
    try {
      const targetStat = await stat(fullPath);
      isDir = targetStat.isDirectory();
    } catch {
      continue;
    }

    if (isDir) {
      const realDir = normalizeConfigFilePathKey(
        await realpath(fullPath).catch(() => resolve(fullPath)),
      );
      if (options.visitedDirs.has(realDir)) {
        continue;
      }
      options.visitedDirs.add(realDir);
      await discoverPluginCommandsRecursive(rootDir, fullPath, commands, options);
      continue;
    }

    if (!entry.toLowerCase().endsWith(LCODE_COMMAND_DESCRIPTOR.fileExtension)) {
      continue;
    }

    try {
      const content = await readFile(fullPath, "utf-8");
      const parsed = CommandFileParser.parseCommandFile(
        content,
        fullPath,
        LCODE_COMMAND_DESCRIPTOR.format,
      );
      if (!parsed) {
        continue;
      }
      const name = getCommandName(rootDir, fullPath, LCODE_COMMAND_DESCRIPTOR);
      const commandKey = fullPath.replaceAll("\\", "/").toLowerCase();
      if (options.seenFilePaths.has(commandKey)) {
        continue;
      }
      options.seenFilePaths.add(commandKey);
      commands.push({
        ...parsed,
        enabled:
          options.descriptor.pluginEnabled && getCommandEnabled(fullPath, options.enabledOverrides),
        filePath: fullPath,
        id: buildPluginCommandId({
          filePath: fullPath,
          name,
          pluginMarketplace: options.descriptor.pluginMarketplace,
          pluginName: options.descriptor.pluginName,
        }),
        name,
        pluginEnabled: options.descriptor.pluginEnabled,
        pluginMarketplace: options.descriptor.pluginMarketplace,
        pluginName: options.descriptor.pluginName,
        scope: "global",
        source: "plugin",
      });
    } catch {
      // 插件命令本身由插件管理；单个文件解析失败不阻断其它命令展示。
    }
  }
}

async function discoverUserCommandsRecursive(
  rootDir: string,
  currentDir: string,
  commands: UserCommand[],
  options: {
    descriptor: CommandAgentSourceDescriptor;
    scope: UserCommand["scope"];
    enabledOverrides: ReadonlyMap<string, boolean>;
    projectPath?: string;
    visitedDirs: Set<string>;
  },
): Promise<void> {
  const descriptor = options.descriptor;
  let entries: string[];
  try {
    entries = await readdir(currentDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(currentDir, entry);

    // 跳过隐藏文件和目录
    if (entry.startsWith(".")) {
      continue;
    }

    let isDir = false;
    try {
      const targetStat = await stat(fullPath);
      isDir = targetStat.isDirectory();
    } catch {
      // 无法访问或悬空软链接，跳过
      continue;
    }

    if (isDir) {
      const realDir = normalizeConfigFilePathKey(
        await realpath(fullPath).catch(() => resolve(fullPath)),
      );
      if (options.visitedDirs.has(realDir)) {
        continue;
      }
      options.visitedDirs.add(realDir);
      // 递归扫描子目录（支持符号链接目录并防循环）
      await discoverUserCommandsRecursive(rootDir, fullPath, commands, options);
      continue;
    }

    if (entry.toLowerCase().endsWith(descriptor.fileExtension)) {
      try {
        const content = await readFile(fullPath, "utf-8");
        const parsed = CommandFileParser.parseCommandFile(content, fullPath, descriptor.format);
        if (parsed) {
          const name = getCommandName(rootDir, fullPath, descriptor);
          const location = buildCommandLocation({
            descriptor,
            commandsRoot: rootDir,
            scope: options.scope,
            ...(options.projectPath ? { projectPath: options.projectPath } : {}),
          });
          commands.push({
            ...parsed,
            name,
            agentSource: descriptor.agentSource,
            location,
            id: buildCommandId(descriptor.agentSource, options.scope, name, location),
            source: "user",
            enabled: getCommandEnabled(fullPath, options.enabledOverrides),
            scope: options.scope,
            ...(options.projectPath ? { projectPath: options.projectPath } : {}),
          });
        }
      } catch {
        // 解析失败就跳过
      }
    }
  }
}

async function discoverCommandsRoot(params: {
  descriptor: CommandAgentSourceDescriptor;
  commandsRoot: string;
  scope: UserCommand["scope"];
  commands: UserCommand[];
  enabledOverrides: ReadonlyMap<string, boolean>;
  projectPath?: string;
}): Promise<number> {
  const beforeCount = params.commands.length;
  try {
    await access(params.commandsRoot);
  } catch {
    return 0;
  }

  try {
    const visitedDirs = new Set<string>([
      normalizeConfigFilePathKey(
        await realpath(params.commandsRoot).catch(() => resolve(params.commandsRoot)),
      ),
    ]);
    await discoverUserCommandsRecursive(params.commandsRoot, params.commandsRoot, params.commands, {
      descriptor: params.descriptor,
      scope: params.scope,
      enabledOverrides: params.enabledOverrides,
      visitedDirs,
      ...(params.projectPath ? { projectPath: params.projectPath } : {}),
    });
  } catch {
    // 扫描出错时返回已发现的命令
  }
  return params.commands.length - beforeCount;
}

async function discoverCommandsFromDirectorySources(params: {
  descriptors: readonly CommandAgentSourceDescriptor[];
  commandsRootForDescriptor: (descriptor: CommandAgentSourceDescriptor) => string;
  scope: UserCommand["scope"];
  commands: UserCommand[];
  enabledOverrides: ReadonlyMap<string, boolean>;
  projectPath?: string;
}): Promise<void> {
  // 修复依据：与 CLI resolveDefaultCustomCommandRoots 对齐，同 scope 下 `.lcode/commands`
  // 与 `.agents/commands` 合并扫描并按先到先赢去重，不再在 `.lcode` 非空时直接截断 `.agents`。
  for (const descriptor of params.descriptors) {
    await discoverCommandsRoot({
      descriptor,
      commandsRoot: params.commandsRootForDescriptor(descriptor),
      commands: params.commands,
      enabledOverrides: params.enabledOverrides,
      scope: params.scope,
      ...(params.projectPath ? { projectPath: params.projectPath } : {}),
    });
  }
}
