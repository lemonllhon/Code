import { estimatePromptTokens } from "../session/token-estimator.js";
import type { ProviderUsageGroup, ProviderUsageRequestRecord } from "../session/usage-analytics.js";
import type { SkillUsageMode } from "./skills-types.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const SKILL_NAME_PATTERN = /^[\w][\w.:-]{0,119}$/u;
const SKILL_PATH_PATTERN = /(?:^|\/)([^/\s"'\\]+)\/SKILL\.md$/iu;
const READ_TOOLS = new Set(["read", "read_file", "view_file"]);
const SHELL_TOOLS = new Set(["bash", "exec_command", "shell", "shell_command", "run_command"]);
const READ_SHELL_PROGRAMS = new Set(["cat", "head", "tail", "nl", "less", "bat", "sed"]);

export interface SkillUsageSignal {
  name: string;
  signal: "explicit" | "inferred";
}

export interface SkillUsageCounters {
  explicitCalls: number;
  inferredReadCalls: number;
  lastUsedAt?: number;
}

export interface SkillUsageRoiMetrics {
  explicitCalls: number;
  inferredReadCalls: number;
  totalCalls: number;
  lastUsedAt?: number;
  /** auto 模式常驻系统提示词估算 token 开销；manual / disabled 恒为 0。 */
  promptTokenCost: number;
  isZeroUseAuto: boolean;
  windowDays: number;
}

export type PassiveModelHealthStatus = "healthy" | "degraded" | "unhealthy" | "unknown";

export interface PassiveModelHealthBadge {
  status: PassiveModelHealthStatus;
  requestCount: number;
  successRate: number | null;
  rateLimitedCount: number;
  avgTtftMs: number | null;
  cooldownUntil?: number;
  lastErrorCode?: string | null;
}

export interface McpServerUsageRecord {
  serverName: string;
  callCount30d: number;
  lastCalledAt?: number;
}

export interface McpIdleGovernanceEntry {
  id: string;
  name: string;
  callCount30d: number;
  lastCalledAt?: number;
  firstSeenAt?: number;
  idleDays: number;
}

function normalizeSkillName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^\/+/u, "");
  return SKILL_NAME_PATTERN.test(trimmed) ? trimmed : null;
}

function extractSkillNameFromPath(pathValue: unknown): string | null {
  if (typeof pathValue !== "string") return null;
  const match = pathValue.replaceAll("\\", "/").match(SKILL_PATH_PATTERN);
  return match ? normalizeSkillName(match[1]) : null;
}

function parseArgsObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function extractShellSkillReads(command: string): string[] {
  if (!command || command.includes("<<")) return [];
  const names: string[] = [];
  const segments = command.matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^"'\\;&|\n])+/gu);
  for (const [segment] of segments) {
    if (/[<>`]|\$[({]/u.test(segment)) continue;
    const words = Array.from(
      segment.trim().matchAll(/"([^"]*)"|'([^']*)'|([^\s]+)/gu),
      (m) => m[1] ?? m[2] ?? m[3] ?? "",
    );
    if (words[0] === "command") words.shift();
    const program = words.shift()?.split("/").at(-1)?.toLowerCase();
    if (!program || !READ_SHELL_PROGRAMS.has(program)) continue;
    // sed 可能带写副作用，仅接受纯只读打印范围 `-n <start>(,<end>)?p`。
    if (program === "sed" && !/^-n \d+(?:,\d+)?p$/u.test(words.slice(0, 2).join(" "))) continue;
    for (const word of words) {
      const skill = extractSkillNameFromPath(word);
      if (skill) names.push(skill);
    }
  }
  return names;
}

/** 从 LCode 历史工具调用中分离显式 Skill 激活与推断 SKILL.md 读取信号。 */
export function extractSkillSignalsFromToolCall(
  toolName: string | undefined,
  rawArgs: unknown,
): SkillUsageSignal[] {
  const tool = toolName?.trim().toLowerCase();
  if (!tool) return [];
  const args = parseArgsObject(rawArgs);

  if (
    tool === "skill" ||
    tool === "activate_skill" ||
    tool === "get_skill" ||
    tool.endsWith("__get_skill")
  ) {
    const skill = normalizeSkillName(
      args.skill ?? args.name ?? args.Name ?? args.skill_name ?? args.id,
    );
    return skill ? [{ name: skill, signal: "explicit" }] : [];
  }

  const inferred = new Set<string>();
  if (READ_TOOLS.has(tool)) {
    const candidates: unknown[] = [
      args.path,
      args.Path,
      args.file_path,
      args.filePath,
      args.absolutePath,
    ];
    for (const listKey of ["reads", "files", "paths", "requests"]) {
      const list = args[listKey];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (typeof item === "string") candidates.push(item);
        else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          candidates.push(rec.path ?? rec.Path ?? rec.file_path ?? rec.filePath);
        }
      }
    }
    for (const candidate of candidates) {
      const skill = extractSkillNameFromPath(candidate);
      if (skill) inferred.add(skill);
    }
  } else if (SHELL_TOOLS.has(tool)) {
    const rawCmd = args.command ?? args.cmd ?? args.Command ?? args.CommandLine;
    const cmdText = Array.isArray(rawCmd)
      ? rawCmd.join(" ")
      : typeof rawCmd === "string"
        ? rawCmd
        : "";
    for (const skill of extractShellSkillReads(cmdText)) inferred.add(skill);
  }

  return [...inferred].map((name) => ({ name, signal: "inferred" }));
}

export function estimateSkillPromptTokens(skill: {
  name: string;
  description: string;
  mode?: SkillUsageMode;
  enabled: boolean;
}): number {
  const effectiveMode = skill.mode ?? (skill.enabled ? "auto" : "disabled");
  if (effectiveMode !== "auto") return 0;
  const descriptorLine = `- ${skill.name}: ${skill.description}`.trim();
  return estimatePromptTokens(descriptorLine);
}

export function buildSkillUsageRoi(
  skill: { name: string; description: string; mode?: SkillUsageMode; enabled: boolean },
  counters: SkillUsageCounters | undefined,
  windowDays = 30,
): SkillUsageRoiMetrics {
  const explicitCalls = counters?.explicitCalls ?? 0;
  const inferredReadCalls = counters?.inferredReadCalls ?? 0;
  const totalCalls = explicitCalls + inferredReadCalls;
  const promptTokenCost = estimateSkillPromptTokens(skill);
  const effectiveMode = skill.mode ?? (skill.enabled ? "auto" : "disabled");
  return {
    explicitCalls,
    inferredReadCalls,
    totalCalls,
    ...(counters?.lastUsedAt ? { lastUsedAt: counters.lastUsedAt } : {}),
    promptTokenCost,
    isZeroUseAuto: effectiveMode === "auto" && totalCalls === 0,
    windowDays,
  };
}

/**
 * 零 Token 被动模型健康状态推导：仅基于近 24h 真实请求记录与活跃账号冷却态，
 * 绝不发送任何后台探测、基准测试或模型智商校验请求。
 */
export function derivePassiveModelHealth(input: {
  group?: Pick<
    ProviderUsageGroup,
    "requestCount" | "successCount" | "errorCount" | "retryCount" | "avgTimeToFirstTokenMs"
  >;
  recentRequests?: ReadonlyArray<
    Pick<ProviderUsageRequestRecord, "status" | "errorCode" | "startedAt" | "timeToFirstTokenMs">
  >;
  cooldownUntil?: number;
  nowMs?: number;
}): PassiveModelHealthBadge {
  const nowMs = input.nowMs ?? Date.now();
  const activeCooldown =
    typeof input.cooldownUntil === "number" && input.cooldownUntil > nowMs
      ? input.cooldownUntil
      : undefined;
  const requestCount = input.group?.requestCount ?? input.recentRequests?.length ?? 0;
  const successCount =
    input.group?.successCount ??
    input.recentRequests?.filter((r) => r.status === "completed").length ??
    0;
  const errorCount =
    input.group?.errorCount ??
    input.recentRequests?.filter((r) => r.status === "error").length ??
    0;
  const recent = [...(input.recentRequests ?? [])].sort((a, b) => b.startedAt - a.startedAt);
  const rateLimitedCount = recent.filter((r) => r.errorCode === "rate_limited").length;
  const lastErrorCode = recent.find((r) => r.status === "error")?.errorCode ?? null;
  const avgTtftMs =
    input.group?.avgTimeToFirstTokenMs ??
    (() => {
      const valid = recent
        .map((r) => r.timeToFirstTokenMs)
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);
      return valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
    })();

  if (requestCount === 0 && !activeCooldown) {
    return {
      status: "unknown",
      requestCount: 0,
      successRate: null,
      rateLimitedCount: 0,
      avgTtftMs: null,
    };
  }

  const completedOrError = successCount + errorCount;
  const successRate = completedOrError > 0 ? successCount / completedOrError : null;
  const errorRate = completedOrError > 0 ? errorCount / completedOrError : 0;

  let consecutiveErrors = 0;
  for (const item of recent) {
    if (item.status === "error") consecutiveErrors += 1;
    else if (item.status === "completed") break;
  }

  let status: PassiveModelHealthStatus = "healthy";
  if (
    consecutiveErrors >= 3 ||
    (completedOrError >= 2 && errorRate >= 0.5) ||
    (activeCooldown && completedOrError > 0 && successCount === 0)
  ) {
    status = "unhealthy";
  } else if (
    activeCooldown ||
    rateLimitedCount > 0 ||
    errorRate >= 0.2 ||
    (input.group?.retryCount ?? 0) >= Math.max(2, Math.ceil(requestCount * 0.4))
  ) {
    status = "degraded";
  }

  return {
    status,
    requestCount,
    successRate,
    rateLimitedCount,
    avgTtftMs: avgTtftMs == null ? null : Math.round(avgTtftMs),
    ...(activeCooldown ? { cooldownUntil: activeCooldown } : {}),
    ...(lastErrorCode ? { lastErrorCode } : {}),
  };
}

export function extractMcpServerNameFromTool(toolName: string): string | null {
  if (!toolName.startsWith("mcp__")) return null;
  const rest = toolName.slice(5);
  const sep = rest.indexOf("__");
  if (sep <= 0) return null;
  return rest.slice(0, sep);
}

/**
 * 评估 30 天闲置 MCP 服务：仅标记已启用服务，且基准时间为 max(lastCalledAt, firstSeenAt)，
 * 确保刚新增的 MCP 服务不会被误判为长期闲置。
 */
export function evaluateIdleMcpServers(input: {
  servers: ReadonlyArray<{ id: string; name: string; enabled: boolean }>;
  usageByServer: ReadonlyMap<string, McpServerUsageRecord>;
  firstSeenAtByServer: ReadonlyMap<string, number>;
  nowMs?: number;
  thresholdDays?: number;
}): McpIdleGovernanceEntry[] {
  const nowMs = input.nowMs ?? Date.now();
  const thresholdDays = input.thresholdDays ?? 30;
  const thresholdMs = thresholdDays * DAY_MS;
  const idle: McpIdleGovernanceEntry[] = [];

  for (const server of input.servers) {
    if (!server.enabled) continue;
    const usage = input.usageByServer.get(server.name);
    const firstSeenAt = input.firstSeenAtByServer.get(server.name);
    const lastCalledAt = usage?.lastCalledAt;
    const anchor = Math.max(lastCalledAt ?? 0, firstSeenAt ?? 0);
    if (anchor <= 0) continue;
    const elapsedMs = nowMs - anchor;
    if (elapsedMs < thresholdMs) continue;
    idle.push({
      id: server.id,
      name: server.name,
      callCount30d: usage?.callCount30d ?? 0,
      ...(lastCalledAt ? { lastCalledAt } : {}),
      ...(firstSeenAt ? { firstSeenAt } : {}),
      idleDays: Math.floor(elapsedMs / DAY_MS),
    });
  }

  return idle.sort((a, b) => b.idleDays - a.idleDays || a.name.localeCompare(b.name));
}
