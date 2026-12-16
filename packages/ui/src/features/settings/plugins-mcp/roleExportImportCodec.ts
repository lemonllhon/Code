import type { AgentColor, AgentPermissionMode, AgentSummary, SubAgentConfig } from "@lcode/shared";
import {
  isolatedRoleName,
  isCoreBuiltInSubagentName,
  isValidSubagentName,
} from "@lcode/shared/specialist-role-presets";

const LCODE_ROLE_BUNDLE_FORMAT = "lcode-roles";
const LCODE_ROLE_BUNDLE_VERSION = 1;
export const MAX_ROLE_IMPORT_FILE_BYTES = 2 * 1024 * 1024;

const VALID_COLORS = new Set<AgentColor>([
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

interface LCodeRoleBundleFile {
  format: typeof LCODE_ROLE_BUNDLE_FORMAT;
  version: typeof LCODE_ROLE_BUNDLE_VERSION;
  exportedAt: string;
  roles: SubAgentConfig[];
}

export interface ParsedRoleImportResult {
  roles: SubAgentConfig[];
  skippedInvalid: number;
  error?: string;
}

/** 将 LCode 角色摘要转为可移植导出配置（剔除本机路径与单机 Provider 账号绑定，保留 mcpServers 与只读权限）。 */
function agentSummaryToExportableConfig(agent: AgentSummary): SubAgentConfig {
  return {
    name: agent.name.trim(),
    description: agent.description.trim(),
    systemPrompt: agent.systemPrompt.trim(),
    ...(agent.color ? { color: agent.color } : {}),
    ...(agent.tools && agent.tools.length > 0 ? { tools: [...agent.tools] } : {}),
    ...(agent.disallowedTools && agent.disallowedTools.length > 0
      ? { disallowedTools: [...agent.disallowedTools] }
      : {}),
    ...(agent.isolated ? { isolated: true } : {}),
    ...(agent.injectAgentsMd !== undefined ? { injectAgentsMd: agent.injectAgentsMd } : {}),
    ...(agent.skills && agent.skills.length > 0 ? { skills: [...agent.skills] } : {}),
    ...(agent.permissionMode ? { permissionMode: agent.permissionMode } : {}),
    ...(agent.maxTurns !== undefined ? { maxTurns: agent.maxTurns } : {}),
    ...(agent.background !== undefined ? { background: agent.background } : {}),
    ...(agent.mcpServers && agent.mcpServers.length > 0
      ? { mcpServers: [...agent.mcpServers] }
      : {}),
  };
}

export function serializeLCodeRoleBundle(agents: readonly AgentSummary[]): string {
  const payload: LCodeRoleBundleFile = {
    format: LCODE_ROLE_BUNDLE_FORMAT,
    version: LCODE_ROLE_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    roles: agents
      .filter((agent) => !isCoreBuiltInSubagentName(agent.name))
      .map(agentSummaryToExportableConfig),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function parseImportedRoleFile(fileName: string, content: string): ParsedRoleImportResult {
  if (content.length > MAX_ROLE_IMPORT_FILE_BYTES) {
    return { roles: [], skippedInvalid: 0, error: "file_too_large" };
  }
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    const parsed = parseImportedMarkdownRole(content);
    if (isolatedRoleName(lower) !== undefined)
      for (const role of parsed.roles) role.isolated = true;
    return parsed;
  }
  return parseImportedJsonRoleBundle(content);
}

function parseImportedJsonRoleBundle(content: string): ParsedRoleImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(content.replace(/^\uFEFF/u, ""));
  } catch {
    return { roles: [], skippedInvalid: 0, error: "invalid_json" };
  }

  let candidates: unknown[];
  if (Array.isArray(raw)) {
    candidates = raw;
  } else if (isRecord(raw) && Array.isArray(raw.roles)) {
    candidates = raw.roles;
  } else if (isRecord(raw) && typeof raw.name === "string") {
    candidates = [raw];
  } else {
    return { roles: [], skippedInvalid: 0, error: "invalid_bundle_structure" };
  }

  const roles: SubAgentConfig[] = [];
  const seen = new Set<string>();
  let skippedInvalid = 0;

  for (const item of candidates) {
    const normalized = normalizeImportedRoleConfig(item);
    if (!normalized) {
      skippedInvalid += 1;
      continue;
    }
    const key = normalized.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    roles.push(normalized);
  }

  if (roles.length === 0) {
    return { roles: [], skippedInvalid, error: "no_valid_roles" };
  }
  return { roles, skippedInvalid };
}

function parseImportedMarkdownRole(content: string): ParsedRoleImportResult {
  const normalized = content.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") {
    return { roles: [], skippedInvalid: 1, error: "invalid_markdown" };
  }
  const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (endIndex < 0) {
    return { roles: [], skippedInvalid: 1, error: "invalid_markdown" };
  }

  const frontmatter = parseSimpleFrontmatter(lines.slice(1, endIndex));
  const systemPrompt = lines
    .slice(endIndex + 1)
    .join("\n")
    .trim();
  const candidate = normalizeImportedRoleConfig({
    ...frontmatter,
    systemPrompt,
  });
  if (!candidate) {
    return { roles: [], skippedInvalid: 1, error: "no_valid_roles" };
  }
  return { roles: [candidate], skippedInvalid: 0 };
}

function stripInlineYamlComment(value: string): string {
  let quote: string | undefined;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if ((char === '"' || char === "'") && value[index - 1] !== "\\") {
      quote = quote === char ? undefined : (quote ?? char);
    }
    if (!quote && char === "#" && /\s/u.test(value[index - 1] ?? "")) {
      return value.slice(0, index).trimEnd();
    }
  }
  return value;
}

/** 括号与引号感知的逗号分隔拆分，避免破坏 `Bash(git status, git diff)` 等带逗号工具模式。 */
function splitCommaAwareList(value: string): string[] {
  const items: string[] = [];
  let current = "";
  let quote: string | undefined;
  let parenDepth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if ((char === '"' || char === "'") && value[index - 1] !== "\\") {
      quote = quote === char ? undefined : (quote ?? char);
      current += char;
      continue;
    }
    if (!quote && char === "(") parenDepth += 1;
    if (!quote && char === ")") parenDepth = Math.max(0, parenDepth - 1);
    if (!quote && parenDepth === 0 && char === ",") {
      if (current.trim()) items.push(unquoteScalar(current.trim()));
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) items.push(unquoteScalar(current.trim()));
  return items.filter((item) => item.length > 0);
}

function parseSimpleFrontmatter(lines: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let pendingListKey: string | null = null;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const listMatch = /^\s*-\s+(.*)$/u.exec(rawLine);
    if (listMatch && pendingListKey) {
      const current = Array.isArray(result[pendingListKey])
        ? (result[pendingListKey] as unknown[])
        : [];
      const itemVal = stripInlineYamlComment(listMatch[1]?.trim() ?? "");
      if (itemVal) current.push(unquoteScalar(itemVal));
      result[pendingListKey] = current;
      continue;
    }
    pendingListKey = null;
    const kv = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/u.exec(trimmed);
    if (!kv) continue;
    const key = kv[1]!;
    const rawVal = stripInlineYamlComment(kv[2]?.trim() ?? "");
    if (!rawVal) {
      result[key] = [];
      pendingListKey = key;
      continue;
    }
    if (rawVal === "true") result[key] = true;
    else if (rawVal === "false") result[key] = false;
    else if (/^\d+$/u.test(rawVal)) result[key] = Number(rawVal);
    else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
      result[key] = splitCommaAwareList(rawVal.slice(1, -1));
    } else {
      result[key] = unquoteScalar(rawVal);
    }
  }
  return result;
}

function unquoteScalar(value: string): string {
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    // 一次性单遍反转义，避免把字面量 \\n 误替换为换行，也不把双引号转义套到单引号字符串。
    const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t" };
    return value.slice(1, -1).replace(/\\(["\\nrt])/gu, (_m, ch: string) => escapes[ch] ?? ch);
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/gu, "'");
  }
  return value;
}

function normalizeImportedRoleConfig(value: unknown): SubAgentConfig | null {
  if (!isRecord(value)) return null;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const description = typeof value.description === "string" ? value.description.trim() : "";
  const systemPrompt = typeof value.systemPrompt === "string" ? value.systemPrompt.trim() : "";
  if (!name || !isValidSubagentName(name) || isCoreBuiltInSubagentName(name)) {
    return null;
  }
  if (!description || !systemPrompt) {
    return null;
  }
  const color =
    typeof value.color === "string" && VALID_COLORS.has(value.color as AgentColor)
      ? (value.color as AgentColor)
      : undefined;
  const permissionMode =
    typeof value.permissionMode === "string" &&
    VALID_PERMISSION_MODES.has(value.permissionMode as AgentPermissionMode)
      ? (value.permissionMode as AgentPermissionMode)
      : undefined;
  // 与 CLI/Services 一致：支持 YAML 数组及逗号/空格分隔字符串，避免导入 `disallowedTools: Edit, Write` 时静默丢失只读约束。
  const tools = toFlexibleStringArray(value.tools);
  const disallowedTools = toFlexibleStringArray(value.disallowedTools);
  const skills = toFlexibleStringArray(value.skills);
  const mcpServers = Array.isArray(value.mcpServers)
    ? value.mcpServers.length > 0
      ? value.mcpServers
      : undefined
    : toFlexibleStringArray(value.mcpServers);
  const maxTurns =
    typeof value.maxTurns === "number" &&
    Number.isInteger(value.maxTurns) &&
    value.maxTurns > 0 &&
    value.maxTurns <= 200
      ? value.maxTurns
      : undefined;
  const background = typeof value.background === "boolean" ? value.background : undefined;
  const injectAgentsMd =
    typeof value.injectAgentsMd === "boolean" ? value.injectAgentsMd : undefined;

  return {
    name,
    description,
    systemPrompt,
    ...(color ? { color } : {}),
    ...(tools ? { tools } : {}),
    ...(disallowedTools ? { disallowedTools } : {}),
    ...(skills ? { skills } : {}),
    ...(mcpServers ? { mcpServers } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
    ...(background !== undefined ? { background } : {}),
    ...(value.isolated === true ? { isolated: true } : {}),
    ...(injectAgentsMd !== undefined ? { injectAgentsMd } : {}),
  };
}

function toFlexibleStringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    return items.length > 0 ? items : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parts = trimmed.includes(",")
      ? splitCommaAwareList(trimmed)
      : trimmed.split(/\s+/u).filter((item) => item.length > 0);
    return parts.length > 0 ? parts : undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
