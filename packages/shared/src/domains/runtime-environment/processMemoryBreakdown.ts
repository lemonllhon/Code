import type { ResourceUsageProcess, ResourceUsageSnapshot } from "../../protocol/ipc/protocol.js";

export type FullStackMemoryRole = "electron" | "host" | "agent" | "execd" | "lsp" | "mcp" | "other";

export const FULL_STACK_MEMORY_ROLE_ORDER: readonly FullStackMemoryRole[] = [
  "electron",
  "host",
  "agent",
  "execd",
  "lsp",
  "mcp",
  "other",
];

export interface FullStackMemoryRow {
  role: FullStackMemoryRole;
  processCount: number;
  memoryBytes: number;
  sharePercent: number;
  hasUnsampled: boolean;
}

export interface LspLanguageMemoryRow {
  language: string;
  processCount: number;
  memoryBytes: number;
}

export interface FullStackMemoryBreakdown {
  sampledAt: number;
  totalAppBytes: number;
  systemTotalBytes: number;
  softCeilingBytes: number;
  overSoftCeiling: boolean;
  stacks: FullStackMemoryRow[];
  lspByLanguage: LspLanguageMemoryRow[];
}

export interface SanitizedMemoryBreakdownExport {
  schemaVersion: 1;
  exportedAtIso: string;
  sampledAtIso: string;
  totalAppMiB: number;
  systemTotalMiB: number;
  softCeilingMiB: number;
  overSoftCeiling: boolean;
  stacks: Array<{
    role: FullStackMemoryRole;
    processCount: number;
    memoryMiB: number;
    sharePercent: number;
  }>;
  lspByLanguage: Array<{
    language: string;
    processCount: number;
    memoryMiB: number;
  }>;
}

const MIB = 1024 * 1024;
export const SOFT_MEMORY_CEILING_FLOOR_BYTES = 256 * MIB;

export function computeSoftMemoryCeilingBytes(systemTotalBytes: number): number {
  if (!Number.isFinite(systemTotalBytes) || systemTotalBytes <= 0) {
    return SOFT_MEMORY_CEILING_FLOOR_BYTES;
  }
  return Math.max(SOFT_MEMORY_CEILING_FLOOR_BYTES, Math.floor(systemTotalBytes / 4));
}

const LSP_PATTERNS: ReadonlyArray<{ language: string; pattern: RegExp }> = [
  { language: "TypeScript / JS", pattern: /typescript-language-server|tsserver|vtsls/iu },
  { language: "Python", pattern: /pyright|basedpyright|pylsp|ruff-lsp/iu },
  { language: "Rust", pattern: /rust-analyzer/iu },
  { language: "Go", pattern: /\bgopls\b/iu },
  { language: "C / C++", pattern: /\bclangd\b/iu },
  { language: "Java", pattern: /\bjdtls\b|eclipse\.jdt/iu },
  { language: "C#", pattern: /omnisharp|csharp-ls/iu },
  { language: "Lua", pattern: /lua-language-server/iu },
  { language: "YAML / JSON", pattern: /(?:yaml|json)-language-server/iu },
];

export function detectLspLanguage(
  processInfo: Pick<ResourceUsageProcess, "name" | "groupKey" | "groupLabel">,
): string | null {
  const haystack = `${processInfo.name} ${processInfo.groupKey} ${processInfo.groupLabel}`;
  for (const { language, pattern } of LSP_PATTERNS) {
    if (pattern.test(haystack)) return language;
  }
  if (/(?:^|[-_\s])lsp(?:$|[-_\s])|language[-_ ]?server/iu.test(haystack)) {
    return "Other LSP";
  }
  return null;
}

export function classifyFullStackMemoryRole(
  processInfo: Pick<ResourceUsageProcess, "name" | "category" | "groupKey" | "groupLabel">,
): { role: FullStackMemoryRole; lspLanguage?: string } {
  const haystack =
    `${processInfo.name} ${processInfo.groupKey} ${processInfo.groupLabel}`.toLowerCase();
  if (haystack.includes("lcode-execd") || haystack.includes("execd")) {
    return { role: "execd" };
  }
  const lspLanguage = detectLspLanguage(processInfo);
  if (lspLanguage) {
    return { role: "lsp", lspLanguage };
  }
  if (
    processInfo.category !== "base" ||
    haystack.includes("mcp") ||
    processInfo.groupKey.startsWith("mcp:")
  ) {
    return { role: "mcp" };
  }
  if (
    processInfo.groupKey === "host" ||
    haystack.includes("local-host") ||
    haystack.includes("scheduler")
  ) {
    return { role: "host" };
  }
  if (
    processInfo.groupKey === "cli" ||
    haystack.includes("lcode-agent") ||
    haystack.includes("lcode-cli")
  ) {
    return { role: "agent" };
  }
  if (
    processInfo.groupKey === "main" ||
    processInfo.groupKey === "gpu" ||
    processInfo.groupKey === "renderer" ||
    processInfo.groupKey === "utility" ||
    haystack.includes("electron") ||
    haystack.includes("lcode-main") ||
    haystack.includes("renderer")
  ) {
    return { role: "electron" };
  }
  return { role: "other" };
}

export function classifyFullStackMemoryBreakdown(
  snapshot: ResourceUsageSnapshot,
): FullStackMemoryBreakdown {
  const totals = new Map<
    FullStackMemoryRole,
    { processCount: number; memoryBytes: number; hasUnsampled: boolean }
  >(
    FULL_STACK_MEMORY_ROLE_ORDER.map((role) => [
      role,
      { processCount: 0, memoryBytes: 0, hasUnsampled: false },
    ]),
  );
  const lspMap = new Map<string, { processCount: number; memoryBytes: number }>();

  let processSumBytes = 0;
  for (const proc of snapshot.processes) {
    const bytes = Number.isFinite(proc.memoryBytes) && proc.memoryBytes > 0 ? proc.memoryBytes : 0;
    processSumBytes += bytes;
    const { role, lspLanguage } = classifyFullStackMemoryRole(proc);
    const bucket = totals.get(role)!;
    bucket.processCount += 1;
    bucket.memoryBytes += bytes;
    if (!proc.sampled) bucket.hasUnsampled = true;

    if (role === "lsp" && lspLanguage) {
      const langBucket = lspMap.get(lspLanguage) ?? { processCount: 0, memoryBytes: 0 };
      langBucket.processCount += 1;
      langBucket.memoryBytes += bytes;
      lspMap.set(lspLanguage, langBucket);
    }
  }

  const totalAppBytes = snapshot.app.memoryBytes > 0 ? snapshot.app.memoryBytes : processSumBytes;
  const denom = Math.max(1, processSumBytes || totalAppBytes);
  const stacks: FullStackMemoryRow[] = FULL_STACK_MEMORY_ROLE_ORDER.map((role) => {
    const bucket = totals.get(role)!;
    return {
      role,
      processCount: bucket.processCount,
      memoryBytes: bucket.memoryBytes,
      sharePercent: Math.round((bucket.memoryBytes / denom) * 1000) / 10,
      hasUnsampled: bucket.hasUnsampled,
    };
  });
  const lspByLanguage: LspLanguageMemoryRow[] = [...lspMap.entries()]
    .map(([language, stats]) => ({ language, ...stats }))
    .sort((a, b) => b.memoryBytes - a.memoryBytes || a.language.localeCompare(b.language));

  const softCeilingBytes = computeSoftMemoryCeilingBytes(snapshot.system.memoryTotalBytes);
  return {
    sampledAt: snapshot.sampledAt,
    totalAppBytes,
    systemTotalBytes: snapshot.system.memoryTotalBytes,
    softCeilingBytes,
    overSoftCeiling: totalAppBytes > softCeilingBytes,
    stacks,
    lspByLanguage,
  };
}

function toMiB(bytes: number): number {
  return Math.round((bytes / MIB) * 10) / 10;
}

/** 构造脱敏诊断 JSON 快照：不含绝对路径、用户名、命令行参数或原始 PID。 */
export function buildSanitizedMemoryBreakdownExport(
  breakdown: FullStackMemoryBreakdown,
  nowMs = Date.now(),
): SanitizedMemoryBreakdownExport {
  return {
    schemaVersion: 1,
    exportedAtIso: new Date(nowMs).toISOString(),
    sampledAtIso: new Date(breakdown.sampledAt).toISOString(),
    totalAppMiB: toMiB(breakdown.totalAppBytes),
    systemTotalMiB: toMiB(breakdown.systemTotalBytes),
    softCeilingMiB: toMiB(breakdown.softCeilingBytes),
    overSoftCeiling: breakdown.overSoftCeiling,
    stacks: breakdown.stacks
      .filter((s) => s.processCount > 0)
      .map((s) => ({
        role: s.role,
        processCount: s.processCount,
        memoryMiB: toMiB(s.memoryBytes),
        sharePercent: s.sharePercent,
      })),
    lspByLanguage: breakdown.lspByLanguage.map((entry) => ({
      language: entry.language,
      processCount: entry.processCount,
      memoryMiB: toMiB(entry.memoryBytes),
    })),
  };
}
