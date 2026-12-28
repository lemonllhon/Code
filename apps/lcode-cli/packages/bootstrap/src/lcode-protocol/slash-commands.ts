import { resolve } from "node:path";
import {
  BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES,
  builtinSlashCommandSuggestions,
  type LCodeSlashCommand,
} from "@lcode/shared";
import {
  listLCodeCustomCommands,
  type ListLCodeCustomCommandsOptions,
} from "../custom-commands.js";
import {
  APP_PROTOCOL_APP_ONLY_BUILTIN_SLASH_COMMANDS,
  APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES,
  isReservedLCodeSlashCommandName,
} from "../slash-command-surface.js";

/**
 * 这些内置命令都依赖 dynamic workflow 工具簇。Bug 原因是只过滤 `/workflow` 会在远端
 * 显式关闭能力时留下可见但不可执行的 `/lemon`；目录装配必须使用同一门禁一起剔除。
 */
const DYNAMIC_WORKFLOW_SLASH_COMMAND_NAMES = new Set(["workflow", "lemon"]);

const DEFAULT_PROTOCOL_SLASH_COMMANDS_CACHE_TTL_MS = 5_000;
const MAX_PROTOCOL_SLASH_COMMANDS_CACHE_ENTRIES = 32;

interface SlashCommandsCacheEntry {
  commands: LCodeSlashCommand[];
  expiresAt: number;
  workingDirectory: string;
}

const protocolSlashCommandsCache = new Map<string, SlashCommandsCacheEntry>();
const protocolSlashCommandsInFlight = new Map<
  string,
  Promise<{ commands: LCodeSlashCommand[]; cacheable: boolean }>
>();
let protocolSlashCommandsCacheGeneration = 0;

export interface ListProtocolSlashCommandsOptions extends ListLCodeCustomCommandsOptions {
  /**
   * 进程内短 TTL 缓存时长（毫秒，默认 5000ms）。传 0 显式绕过缓存实时重扫；
   * 显式传入自定义 env 时始终绕过缓存以保证多环境与测试隔离。
   */
  cacheTtlMs?: number;
  /**
   * 动态工作流灰度门。**只有显式 false
   * 才剔除**依赖工作流的命令：CLI 自身的目录装配（TUI / 未参与灰度的调用方）缺席该字段，
   * 必须保持原样。协议服务端一律从 appRuntimePreferences 传入显式布尔。
   */
  dynamicWorkflowEnabled?: boolean;
}

export function invalidateProtocolSlashCommandsCache(workingDirectory?: string): void {
  protocolSlashCommandsCacheGeneration += 1;
  if (!workingDirectory) {
    protocolSlashCommandsCache.clear();
    protocolSlashCommandsInFlight.clear();
    return;
  }
  const normalizedDir = resolve(workingDirectory);
  for (const [key, entry] of protocolSlashCommandsCache.entries()) {
    if (entry.workingDirectory === normalizedDir) {
      protocolSlashCommandsCache.delete(key);
    }
  }
  for (const key of protocolSlashCommandsInFlight.keys()) {
    if (key.includes(JSON.stringify(normalizedDir))) {
      protocolSlashCommandsInFlight.delete(key);
    }
  }
}

export async function listProtocolSlashCommands(
  options: ListProtocolSlashCommandsOptions = {},
): Promise<LCodeSlashCommand[]> {
  const ttlMs =
    options.cacheTtlMs === undefined
      ? DEFAULT_PROTOCOL_SLASH_COMMANDS_CACHE_TTL_MS
      : Math.max(0, Math.floor(options.cacheTtlMs));
  // 原因：server-operations 与 v4-workspace-config 常直接透传 context.deps.env（生产中即为 process.env），
  // 仅允许 undefined 会导致生产热路径全部绕过缓存；同时保留对自定义 env 对象的隔离绕过。
  const isDefaultEnv = options.env === undefined || options.env === process.env;
  const useCache = ttlMs > 0 && isDefaultEnv;
  if (!useCache) {
    const outcome = await computeProtocolSlashCommands(options);
    return cloneSlashCommands(outcome.commands);
  }

  const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
  const cacheKey = buildSlashCommandsCacheKey(workingDirectory, options);
  const now = Date.now();
  const cached = protocolSlashCommandsCache.get(cacheKey);
  if (cached) {
    if (now < cached.expiresAt) {
      // LRU 触碰保鲜，确保高频活跃工作区留在有界缓存内。
      protocolSlashCommandsCache.delete(cacheKey);
      protocolSlashCommandsCache.set(cacheKey, cached);
      return cloneSlashCommands(cached.commands);
    }
    protocolSlashCommandsCache.delete(cacheKey);
  }

  const existingInFlight = protocolSlashCommandsInFlight.get(cacheKey);
  if (existingInFlight) {
    const shared = await existingInFlight;
    return cloneSlashCommands(shared.commands);
  }

  // 原因：buildSessionSnapshot 每次打开/切换会话都会同步调用 listProtocolSlashCommands 重扫配置与全部插件目录，
  // 生产慢日志显示该单阶段耗时 350~726ms（占 buildSnapshot 97%~99%）。
  // 修复依据：在唯一所有者处增加有界短 TTL 缓存与同键并发单飞合并，并按代次防止失效前的旧扫描回写脏结果。
  const startedGeneration = protocolSlashCommandsCacheGeneration;
  const pending = computeProtocolSlashCommands(options);
  protocolSlashCommandsInFlight.set(cacheKey, pending);
  try {
    const result = await pending;
    if (result.cacheable && protocolSlashCommandsCacheGeneration === startedGeneration) {
      writeSlashCommandsCacheEntry(cacheKey, {
        commands: cloneSlashCommands(result.commands),
        expiresAt: Date.now() + ttlMs,
        workingDirectory,
      });
    }
    return cloneSlashCommands(result.commands);
  } finally {
    if (protocolSlashCommandsInFlight.get(cacheKey) === pending) {
      protocolSlashCommandsInFlight.delete(cacheKey);
    }
  }
}

async function computeProtocolSlashCommands(
  options: ListProtocolSlashCommandsOptions,
): Promise<{ commands: LCodeSlashCommand[]; cacheable: boolean }> {
  const builtins = listAppProtocolBuiltinSlashCommands();
  let customCommands: Awaited<ReturnType<typeof listLCodeCustomCommands>>["commands"] = [];
  let cacheable = true;
  try {
    customCommands = (await listLCodeCustomCommands(options)).commands;
  } catch {
    // 自定义命令发现失败不应阻断 session snapshot；保留可执行的内置协议命令，且不缓存失败态。
    customCommands = [];
    cacheable = false;
  }

  const commands = pinWorkflowAfterGoal([
    ...builtins,
    ...customCommands
      .filter((command) => !command.disableNonInteractive)
      .filter((command) => !isReservedLCodeSlashCommandName(command.name))
      // 灰度关闭：composer 的加号菜单与 `/` 面板都只读这份目录，剔除即两个入口一起消失。开启时后面的 pinWorkflowAfterGoal 继续把 `/workflow` 钉在 goal 之后。
      .filter(
        (command) =>
          options.dynamicWorkflowEnabled !== false ||
          !DYNAMIC_WORKFLOW_SLASH_COMMAND_NAMES.has(command.name),
      )
      .map((command) => ({
        description: command.description,
        inputHint: `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}`,
        name: command.name,
        source: "custom" as const,
      })),
  ]);
  return { commands, cacheable };
}

function buildSlashCommandsCacheKey(
  workingDirectory: string,
  options: ListProtocolSlashCommandsOptions,
): string {
  return JSON.stringify([
    workingDirectory,
    options.homeDirectory ?? "",
    options.projectConfigPath ?? "",
    options.userConfigPath ?? "",
    options.skipUserConfig === true,
    options.dynamicWorkflowEnabled === false,
  ]);
}

function writeSlashCommandsCacheEntry(key: string, entry: SlashCommandsCacheEntry): void {
  if (protocolSlashCommandsCache.has(key)) {
    protocolSlashCommandsCache.delete(key);
  }
  protocolSlashCommandsCache.set(key, entry);
  while (protocolSlashCommandsCache.size > MAX_PROTOCOL_SLASH_COMMANDS_CACHE_ENTRIES) {
    const oldestKey = protocolSlashCommandsCache.keys().next().value;
    if (oldestKey === undefined) break;
    protocolSlashCommandsCache.delete(oldestKey);
  }
}

function cloneSlashCommands(commands: readonly LCodeSlashCommand[]): LCodeSlashCommand[] {
  return commands.map((command) => ({ ...command }));
}

/**
 * App `/` 面板按本目录顺序展示，本函数是唯一的排序点（UI 不维护排序白名单）。
 * `workflow` 是 lcode-guide 内置插件的自定义命令，
 * 按发现顺序会沉在 custom 段末尾；产品要求它与 `goal` 一样作为「开启一段工作」的入口，
 * 紧随 goal 之后。
 * 只调顺序：来源、去重与 reserved 规则不变；任一方缺席时保持原序。
 */
function pinWorkflowAfterGoal(commands: LCodeSlashCommand[]): LCodeSlashCommand[] {
  const workflowIndex = commands.findIndex((command) => command.name === "workflow");
  if (workflowIndex < 0 || !commands.some((command) => command.name === "goal")) return commands;
  const [workflow] = commands.splice(workflowIndex, 1);
  const goalIndex = commands.findIndex((command) => command.name === "goal");
  commands.splice(goalIndex + 1, 0, workflow!);
  return commands;
}

function listAppProtocolBuiltinSlashCommands(): LCodeSlashCommand[] {
  const sharedBuiltins = APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES.flatMap((name) => {
    const command = BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES.find((entry) => entry.name === name);
    if (!command) return [];
    return builtinSlashCommandSuggestions(command).map((item) => ({
      description: item.summary,
      inputHint: item.usage,
      name: item.name,
      source: "builtin" as const,
    }));
  });
  return [...sharedBuiltins, ...APP_PROTOCOL_APP_ONLY_BUILTIN_SLASH_COMMANDS];
}
