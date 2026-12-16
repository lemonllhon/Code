import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { AgentColor, AgentPermissionMode, SubAgentConfig } from "@lcode/shared";
import {
  SUBAGENT_NAME_MAX_LENGTH,
  SUBAGENT_NAME_MIN_LENGTH,
  SUBAGENT_NAME_PATTERN,
  isolatedRoleName,
  isCoreBuiltInSubagentName,
  isValidSubagentName,
} from "@lcode/shared/specialist-role-presets";
import { normalizeSubagentModelSelection } from "./subagentModelSelection.js";
import { parseSubagentMarkdown } from "./subagentMarkdown.js";

const VALID_AGENT_COLORS = new Set<AgentColor>([
  "red",
  "blue",
  "green",
  "yellow",
  "purple",
  "orange",
  "pink",
  "cyan",
]);
const VALID_PERMISSION_MODES = new Set<AgentPermissionMode>(["auto", "plan"]);
const MAX_TURNS_UPPER_BOUND = 200;

export function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = relative(resolve(rootDir), resolve(candidatePath));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

function normalizeOptionalStringArray(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${fieldName} must be an array of strings`);
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error(`${fieldName} must contain only strings`);
    const trimmed = item.trim();
    if (trimmed.length > 0) items.push(trimmed);
  }
  return items.length > 0 ? items : undefined;
}

/**
 * 服务端强校验与归一化 SubAgentConfig（供 createAgent / updateAgent / importRoles 共享），
 * 拦截非字符串字段、非法 maxTurns / permissionMode 注入及核心内置保留名冲突。
 */
export function sanitizeAndValidateSubAgentConfig(raw: unknown): SubAgentConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Role config must be an object");
  }
  const record = raw as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (name.length < SUBAGENT_NAME_MIN_LENGTH || name.length > SUBAGENT_NAME_MAX_LENGTH) {
    throw new Error(
      `Name must be between ${SUBAGENT_NAME_MIN_LENGTH} and ${SUBAGENT_NAME_MAX_LENGTH} characters`,
    );
  }
  if (!SUBAGENT_NAME_PATTERN.test(name) || !isValidSubagentName(name)) {
    throw new Error("Name can only contain letters, numbers, hyphens, and underscores");
  }
  if (isCoreBuiltInSubagentName(name)) {
    throw new Error(`Agent name "${name}" is reserved by a core built-in agent`);
  }
  const description = typeof record.description === "string" ? record.description.trim() : "";
  if (!description) throw new Error("Description is required");
  const systemPrompt = typeof record.systemPrompt === "string" ? record.systemPrompt.trim() : "";
  if (!systemPrompt) throw new Error("System prompt is required");

  let color: AgentColor | undefined;
  if (record.color !== undefined) {
    if (typeof record.color !== "string" || !VALID_AGENT_COLORS.has(record.color as AgentColor)) {
      throw new Error(`Invalid agent color: ${String(record.color)}`);
    }
    color = record.color as AgentColor;
  }

  let permissionMode: AgentPermissionMode | undefined;
  if (record.permissionMode !== undefined) {
    if (
      typeof record.permissionMode !== "string" ||
      !VALID_PERMISSION_MODES.has(record.permissionMode as AgentPermissionMode)
    ) {
      throw new Error(`Invalid permissionMode: ${String(record.permissionMode)}`);
    }
    permissionMode = record.permissionMode as AgentPermissionMode;
  }

  let maxTurns: number | undefined;
  if (record.maxTurns !== undefined) {
    if (
      typeof record.maxTurns !== "number" ||
      !Number.isInteger(record.maxTurns) ||
      record.maxTurns < 1 ||
      record.maxTurns > MAX_TURNS_UPPER_BOUND
    ) {
      throw new Error(`maxTurns must be an integer between 1 and ${MAX_TURNS_UPPER_BOUND}`);
    }
    maxTurns = record.maxTurns;
  }

  if (record.background !== undefined && typeof record.background !== "boolean") {
    throw new Error("background must be a boolean");
  }
  if (record.isolated !== undefined && typeof record.isolated !== "boolean")
    throw new Error("isolated must be a boolean");
  if (record.injectAgentsMd !== undefined && typeof record.injectAgentsMd !== "boolean") {
    throw new Error("injectAgentsMd must be a boolean");
  }

  const tools = normalizeOptionalStringArray(record.tools, "tools");
  const disallowedTools = normalizeOptionalStringArray(record.disallowedTools, "disallowedTools");
  const skills = normalizeOptionalStringArray(record.skills, "skills");

  let mcpServers: unknown[] | undefined;
  if (record.mcpServers !== undefined) {
    if (!Array.isArray(record.mcpServers)) throw new Error("mcpServers must be an array");
    mcpServers = record.mcpServers.length > 0 ? record.mcpServers : undefined;
  }

  return {
    name,
    description,
    systemPrompt,
    modelSelection: normalizeSubagentModelSelection(
      record.modelSelection as SubAgentConfig["modelSelection"],
    ),
    ...(color !== undefined ? { color } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(disallowedTools !== undefined ? { disallowedTools } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(record.background !== undefined ? { background: record.background } : {}),
    ...(record.isolated !== undefined ? { isolated: record.isolated } : {}),
    ...(record.injectAgentsMd !== undefined ? { injectAgentsMd: record.injectAgentsMd } : {}),
    ...(mcpServers !== undefined ? { mcpServers } : {}),
  };
}

/**
 * 删除旧角色文件前的安全边界校验（用于 deleteAgent 与 updateAgent 清理 oldFilePath）：
 * 拒绝非 .md/.markdown、越出允许 agents 根目录以及符号链接逃逸路径。
 */
export async function assertSafeSubagentFilePathForDelete(
  candidatePath: string,
  allowedRoots: readonly string[],
  options: { allowAnyWorkspaceAgentsDir?: boolean } = {},
): Promise<string> {
  const trimmed = typeof candidatePath === "string" ? candidatePath.trim() : "";
  if (!trimmed || !/\.(md|markdown)$/iu.test(trimmed)) {
    throw new Error("Refusing to delete non-markdown subagent file");
  }
  const resolvedCandidate = resolve(trimmed);
  const candidateParent = dirname(resolvedCandidate);
  const physicalParent = await realpath(candidateParent).catch(() => candidateParent);
  const physicalTarget = join(physicalParent, basename(resolvedCandidate));

  const targetStat = await lstat(resolvedCandidate).catch(() => undefined);
  if (targetStat) {
    if (targetStat.isDirectory()) throw new Error("Refusing to delete directory");
    if (targetStat.isSymbolicLink()) {
      throw new Error("Refusing to delete symbolic link outside managed agents root");
    }
  }

  for (const root of allowedRoots) {
    const physicalRoot = await realpath(root).catch(() => resolve(root));
    if (isPathInsideRoot(physicalRoot, physicalTarget)) {
      return resolvedCandidate;
    }
  }

  // 向后兼容旧版不带 scope/workspacePath 的 deleteAgent 调用：仍强约束物理路径位于 .lcode/agents 目录内。
  if (options.allowAnyWorkspaceAgentsDir) {
    const normalizedParent = physicalParent.replace(/\\/gu, "/");
    if (/(?:^|\/)\.lcode\/agents(?:\/[^/]+)*$/u.test(normalizedParent)) {
      return resolvedCandidate;
    }
  }

  throw new Error("Subagent file path is outside managed agents directories");
}

export async function isSameFilePathOnDisk(leftPath: string, rightPath: string): Promise<boolean> {
  if (resolve(leftPath) === resolve(rightPath)) return true;
  if (
    (process.platform === "win32" || process.platform === "darwin") &&
    resolve(leftPath).toLowerCase() === resolve(rightPath).toLowerCase()
  ) {
    return true;
  }
  try {
    const [leftStat, rightStat] = await Promise.all([stat(leftPath), stat(rightPath)]);
    return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
  } catch {
    return false;
  }
}

export async function resolveDeleteAllowedRoots(params: {
  scope?: "user" | "workspace";
  workspacePath?: string;
  userScopeAvailable: boolean;
  resolveUserRoot: () => Promise<string>;
  resolveWorkspaceRoot: (workspacePath: string) => string;
}): Promise<string[]> {
  const allowedRoots: string[] = [];
  if (params.scope === "workspace") {
    const ws = params.workspacePath?.trim();
    if (!ws) throw new Error("Workspace path is required for workspace subagents");
    allowedRoots.push(params.resolveWorkspaceRoot(ws));
  } else if (params.scope === "user") {
    allowedRoots.push(await params.resolveUserRoot());
  } else {
    if (params.userScopeAvailable) allowedRoots.push(await params.resolveUserRoot());
    if (params.workspacePath?.trim()) {
      allowedRoots.push(params.resolveWorkspaceRoot(params.workspacePath.trim()));
    }
  }
  return allowedRoots;
}

export async function collectExistingAgentNamesInDir(targetDir: string): Promise<Set<string>> {
  const existing = new Set<string>();
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(md|markdown)$/iu.test(entry.name)) continue;
    existing.add(
      isolatedRoleName(entry.name) ?? entry.name.replace(/\.(md|markdown)$/iu, "").toLowerCase(),
    );
    const entryPath = join(targetDir, entry.name);
    let content: string;
    try {
      content = await readFile(entryPath, "utf-8");
    } catch (readError) {
      // 并发删除或单个不可读文件跳过，不影响目录中其余角色名查重。
      void readError;
      continue;
    }
    const parsed = parseSubagentMarkdown({
      content,
      path: entryPath,
      scope: "user",
    });
    if (parsed.agent?.name) existing.add(parsed.agent.name.trim().toLowerCase());
  }
  return existing;
}
