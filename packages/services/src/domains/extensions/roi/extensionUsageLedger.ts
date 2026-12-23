import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  buildSkillUsageRoi,
  evaluateIdleMcpServers,
  extractMcpServerNameFromTool,
  extractSkillSignalsFromToolCall,
  type McpIdleGovernanceEntry,
  type McpServerUsageRecord,
  type SkillSummary,
  type SkillUsageCounters,
} from "@lcode/shared";
import { atomicWritePrivateTextFile } from "@lcode/shared/node";
import { getLCodeDataRootDir } from "#src/foundation/paths.js";

const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SKILL_WINDOW_DAYS = 30;
const MCP_SEEN_FILE = "mcp-seen.json";

export function defaultCliSessionDbPath(): string {
  return join(getLCodeDataRootDir(), "cli", "db", "db.sqlite");
}

function defaultMcpSeenPath(): string {
  return join(getLCodeDataRootDir(), MCP_SEEN_FILE);
}

/** 只读扫描本地 CLI SQLite `part` 表，统计近 N 天技能显式激活与 SKILL.md 推断读取次数。 */
export function readSkillUsageSignalsFromSqlite(
  dbPath: string,
  nowMs = Date.now(),
  windowDays = DEFAULT_SKILL_WINDOW_DAYS,
): Map<string, SkillUsageCounters> {
  const counts = new Map<string, SkillUsageCounters>();
  if (!existsSync(dbPath)) return counts;
  let db: InstanceType<typeof DatabaseSync> | null = null;
  const scanSkillRows = (): InstanceType<typeof DatabaseSync> => {
    const handle = new DatabaseSync(dbPath, { readOnly: true });
    const cutoff = nowMs - windowDays * DAY_MS;
    const rows = handle
      .prepare(
        `select time_created as createdAt, data
         from part
         where time_created >= ?
           and (data like '%"Skill"%' or data like '%"skill"%' or data like '%SKILL.md%' or data like '%skill.md%')
         order by time_created desc
         limit 5000`,
      )
      .all(cutoff) as Array<{ createdAt?: number; data?: string }>;

    for (const row of rows) {
      if (typeof row.data !== "string") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.data);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const part = parsed as { type?: string; tool?: string; state?: { input?: unknown } };
      if (part.type !== "tool" || typeof part.tool !== "string") continue;
      const signals = extractSkillSignalsFromToolCall(part.tool, part.state?.input);
      const ts = typeof row.createdAt === "number" ? row.createdAt : undefined;
      for (const sig of signals) {
        const key = sig.name.toLowerCase();
        const existing = counts.get(key) ?? { explicitCalls: 0, inferredReadCalls: 0 };
        if (sig.signal === "explicit") existing.explicitCalls += 1;
        else existing.inferredReadCalls += 1;
        if (ts && (!existing.lastUsedAt || ts > existing.lastUsedAt)) {
          existing.lastUsedAt = ts;
        }
        counts.set(key, existing);
      }
    }
    return handle;
  };
  try {
    db = scanSkillRows();
  } catch (_dbUnavailable) {
    // 数据库尚未初始化或结构较旧时安全降级为空统计，绝不阻断技能列表加载。
    void _dbUnavailable;
  } finally {
    try {
      db?.close();
    } catch (_closeIgnored) {
      // 只读句柄关闭失败不影响已读取的统计结果。
      void _closeIgnored;
    }
  }
  return counts;
}

/** 只读聚合本地 `tool_usage` 表中 `mcp__*` 工具最近调用时间与 30 天调用次数。 */
export function readMcpUsageFromSqlite(
  dbPath: string,
  nowMs = Date.now(),
  windowDays = 30,
): Map<string, McpServerUsageRecord> {
  const byServer = new Map<string, McpServerUsageRecord>();
  if (!existsSync(dbPath)) return byServer;
  let db: InstanceType<typeof DatabaseSync> | null = null;
  const scanMcpRows = (): InstanceType<typeof DatabaseSync> => {
    const handle = new DatabaseSync(dbPath, { readOnly: true });
    const cutoff = nowMs - windowDays * DAY_MS;
    const rows = handle
      .prepare(
        `select
           tool_name as toolName,
           max(started_at) as lastCalledAt,
           sum(case when started_at >= ? then 1 else 0 end) as callCount30d
         from tool_usage
         where tool_name like 'mcp__%'
         group by tool_name`,
      )
      .all(cutoff) as Array<{ toolName?: string; lastCalledAt?: number; callCount30d?: number }>;

    for (const row of rows) {
      if (typeof row.toolName !== "string") continue;
      const serverName = extractMcpServerNameFromTool(row.toolName);
      if (!serverName) continue;
      const existing = byServer.get(serverName) ?? { serverName, callCount30d: 0 };
      existing.callCount30d += Number(row.callCount30d ?? 0);
      if (
        typeof row.lastCalledAt === "number" &&
        Number.isFinite(row.lastCalledAt) &&
        (!existing.lastCalledAt || row.lastCalledAt > existing.lastCalledAt)
      ) {
        existing.lastCalledAt = row.lastCalledAt;
      }
      byServer.set(serverName, existing);
    }
    return handle;
  };
  try {
    db = scanMcpRows();
  } catch (_mcpDbUnavailable) {
    // 兼容旧库或未建库状态。
    void _mcpDbUnavailable;
  } finally {
    try {
      db?.close();
    } catch (_closeIgnored) {
      // 只读句柄关闭失败不影响已读取的 MCP 统计结果。
      void _closeIgnored;
    }
  }
  return byServer;
}

/** 记录每个 MCP 服务首次被观察到的时间戳，避免新安装服务被误判为 30 天闲置。 */
export async function syncMcpFirstSeenWatermark(
  serverNames: readonly string[],
  seenFilePath = defaultMcpSeenPath(),
  nowMs = Date.now(),
): Promise<Map<string, number>> {
  const seen = new Map<string, number>();
  let changed = false;
  const loadSeen = async () => {
    const raw = await readFile(seenFilePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [name, value] of Object.entries(parsed)) {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          seen.set(name, value);
        }
      }
    }
  };
  try {
    await loadSeen();
  } catch (_noWatermarkFile) {
    // 首次运行无水位文件。
    void _noWatermarkFile;
  }
  const activeSet = new Set(serverNames);
  for (const name of activeSet) {
    if (!seen.has(name)) {
      seen.set(name, nowMs);
      changed = true;
    }
  }
  // 清理已移除的旧名字，保证删除后重装重新起算 30 天。
  for (const existing of seen.keys()) {
    if (!activeSet.has(existing)) {
      seen.delete(existing);
      changed = true;
    }
  }
  if (changed) {
    const persistSeen = async () => {
      await mkdir(dirname(seenFilePath), { recursive: true, mode: 0o700 });
      await atomicWritePrivateTextFile(
        seenFilePath,
        JSON.stringify(Object.fromEntries(seen.entries())),
      );
    };
    try {
      await persistSeen();
    } catch (_readOnlyDir) {
      // 只读目录或权限受限时保留内存结果，不阻断列表展示。
      void _readOnlyDir;
    }
  }
  return seen;
}

export function attachSkillRoiMetrics(
  skills: SkillSummary[],
  dbPath = defaultCliSessionDbPath(),
  nowMs = Date.now(),
): SkillSummary[] {
  const signalMap = readSkillUsageSignalsFromSqlite(dbPath, nowMs, DEFAULT_SKILL_WINDOW_DAYS);
  return skills.map((skill) => ({
    ...skill,
    roi: buildSkillUsageRoi(
      skill,
      signalMap.get(skill.name.toLowerCase()),
      DEFAULT_SKILL_WINDOW_DAYS,
    ),
  }));
}

export async function evaluateHostIdleMcpServers(
  servers: ReadonlyArray<{ id: string; name: string; enabled: boolean }>,
  options: { dbPath?: string; seenFilePath?: string; nowMs?: number; thresholdDays?: number } = {},
): Promise<McpIdleGovernanceEntry[]> {
  const nowMs = options.nowMs ?? Date.now();
  const dbPath = options.dbPath ?? defaultCliSessionDbPath();
  const seenFilePath = options.seenFilePath ?? defaultMcpSeenPath();
  const usageByServer = readMcpUsageFromSqlite(dbPath, nowMs, options.thresholdDays ?? 30);
  const firstSeenAtByServer = await syncMcpFirstSeenWatermark(
    servers.map((s) => s.name),
    seenFilePath,
    nowMs,
  );
  return evaluateIdleMcpServers({
    servers,
    usageByServer,
    firstSeenAtByServer,
    nowMs,
    thresholdDays: options.thresholdDays ?? 30,
  });
}
