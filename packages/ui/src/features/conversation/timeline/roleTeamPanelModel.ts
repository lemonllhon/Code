import { create } from "zustand";
import type { AgentColor, AgentSummary } from "@lcode/shared";
import {
  findSpecialistRolePreset,
  isCoreBuiltInSubagentName,
} from "@lcode/shared/specialist-role-presets";
import {
  SUBAGENT_COLOR_CLASS,
  resolveSubagentColorFromName,
} from "@/features/tool-calls/model/subagentColors.js";
import { logger } from "@/shared/lib/logger.js";

export const ROLE_TEAM_ORDER_STORAGE_KEY = "lcode:role-team-panel-order:v1";

/** 内置专业角色在面板中的默认展示顺序：将最常用的设计/研发/审查 6 角色置前，展开后接测试/数据/调研/运维。 */
const DEFAULT_ROLE_DISPLAY_ORDER = new Map<string, number>([
  ["product_manager", 0],
  ["architect", 1],
  ["ui_designer", 2],
  ["frontend", 3],
  ["backend", 4],
  ["reviewer", 5],
  ["tester", 6],
  ["database", 7],
  ["researcher", 8],
  ["devops", 9],
]);

export function normalizeRoleKey(name: string): string {
  return name.trim().toLowerCase();
}

export function isReadOnlyRoleAgent(
  agent: Pick<AgentSummary, "tools" | "disallowedTools" | "permissionMode">,
): boolean {
  if (agent.permissionMode === "plan") {
    return true;
  }
  const disallowed = new Set(agent.disallowedTools ?? []);
  if (disallowed.has("Edit") && disallowed.has("Write")) {
    return true;
  }
  if (agent.tools && !agent.tools.includes("*")) {
    const allowed = new Set(agent.tools);
    return !allowed.has("Edit") && !allowed.has("Write");
  }
  return false;
}

function specialistScopePriority(agent: AgentSummary): number {
  if (agent.scope === "workspace") return 3;
  if (agent.scope === "user" && agent.source === "user") return 2;
  if (agent.source === "plugin") return 1;
  return 0;
}

function compareDefaultRoleOrder(left: AgentSummary, right: AgentSummary): number {
  if (left.scope === "workspace" && right.scope !== "workspace") return -1;
  if (right.scope === "workspace" && left.scope !== "workspace") return 1;
  const leftPresetRank = DEFAULT_ROLE_DISPLAY_ORDER.get(normalizeRoleKey(left.name));
  const rightPresetRank = DEFAULT_ROLE_DISPLAY_ORDER.get(normalizeRoleKey(right.name));
  // 用户自建的非内置命名角色排在内置 10 角色之前，内置角色按研发协作频次排序。
  if (leftPresetRank === undefined && rightPresetRank !== undefined) return -1;
  if (rightPresetRank === undefined && leftPresetRank !== undefined) return 1;
  if (
    leftPresetRank !== undefined &&
    rightPresetRank !== undefined &&
    leftPresetRank !== rightPresetRank
  ) {
    return leftPresetRank - rightPresetRank;
  }
  return left.name.localeCompare(right.name);
}

/** 筛选当前已启用的专业角色（排除 general-purpose / Explore 核心通用内置，按工作区 > 用户 > 插件 > 内置去重，并支持用户自定义拖拽顺序）。 */
export function getEnabledSpecialistRoles(
  agents: readonly AgentSummary[],
  customOrder?: readonly string[],
): AgentSummary[] {
  const deduped = new Map<string, AgentSummary>();
  for (const agent of agents) {
    if (!agent.enabled || isCoreBuiltInSubagentName(agent.name)) continue;
    const key = normalizeRoleKey(agent.name);
    if (!key) continue;
    const existing = deduped.get(key);
    if (!existing || specialistScopePriority(agent) > specialistScopePriority(existing)) {
      deduped.set(key, agent);
    }
  }

  const customIndex = new Map<string, number>();
  if (customOrder && customOrder.length > 0) {
    for (const raw of customOrder) {
      const key = normalizeRoleKey(raw);
      if (key && !customIndex.has(key)) {
        customIndex.set(key, customIndex.size);
      }
    }
  }

  return [...deduped.values()].sort((left, right) => {
    const leftCustom = customIndex.get(normalizeRoleKey(left.name));
    const rightCustom = customIndex.get(normalizeRoleKey(right.name));
    if (leftCustom !== undefined && rightCustom !== undefined) {
      return leftCustom - rightCustom;
    }
    if (leftCustom !== undefined) return -1;
    if (rightCustom !== undefined) return 1;
    return compareDefaultRoleOrder(left, right);
  });
}

/** 统计当前运行中子智能体按角色名（小写）归组的活跃实例数。 */
export function countActiveRolesByKey(
  runningSubagents: ReadonlyArray<{ subagentType?: string }>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const subagent of runningSubagents) {
    const key = normalizeRoleKey(subagent.subagentType ?? "");
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 将正在活跃运行的角色稳定置顶，保证即便原排位在折叠区（第 7~10 位）也能立即露出状态。 */
export function sortRolesWithActiveFirst(
  roles: readonly AgentSummary[],
  activeRoleCounts?: ReadonlyMap<string, number>,
): AgentSummary[] {
  if (!activeRoleCounts || activeRoleCounts.size === 0) {
    return [...roles];
  }
  const active: AgentSummary[] = [];
  const idle: AgentSummary[] = [];
  for (const role of roles) {
    if ((activeRoleCounts.get(normalizeRoleKey(role.name)) ?? 0) > 0) {
      active.push(role);
    } else {
      idle.push(role);
    }
  }
  return [...active, ...idle];
}

/** 根据拖拽起点与落点角色名计算新的角色名称顺序（全小写去重）。 */
export function reorderRoleNames(
  orderedNames: readonly string[],
  activeName: string,
  overName: string,
): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const name of orderedNames) {
    const key = normalizeRoleKey(name);
    if (key && !seen.has(key)) {
      seen.add(key);
      normalized.push(key);
    }
  }
  const fromIndex = normalized.indexOf(normalizeRoleKey(activeName));
  const toIndex = normalized.indexOf(normalizeRoleKey(overName));
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return normalized;
  }
  const next = [...normalized];
  const [moved] = next.splice(fromIndex, 1);
  if (moved !== undefined) {
    next.splice(toIndex, 0, moved);
  }
  return next;
}

export function resolveRoleDisplayLabel(name: string, locale: string): string {
  const preset = findSpecialistRolePreset(name);
  if (!preset) return name;
  return locale.toLowerCase().startsWith("zh") ? preset.labelZh : preset.labelEn;
}

export function resolveRoleColorDotClass(name: string, explicitColor?: AgentColor): string {
  const color: AgentColor =
    explicitColor ?? findSpecialistRolePreset(name)?.color ?? resolveSubagentColorFromName(name);
  return SUBAGENT_COLOR_CLASS[color];
}

function readStoredRoleOrder(): string[] {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(ROLE_TEAM_ORDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map(normalizeRoleKey)
      .filter(Boolean);
  } catch (error) {
    logger.warn("读取角色摆放顺序失败，已回退默认顺序", error);
    return [];
  }
}

function persistRoleOrder(order: readonly string[]): void {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(ROLE_TEAM_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch (error) {
    logger.warn("持久化角色摆放顺序失败", error);
  }
}

interface RoleTeamOrderStoreState {
  order: string[];
  setOrder: (nextOrder: readonly string[]) => void;
  resetOrder: () => void;
}

export const useRoleTeamOrderStore = create<RoleTeamOrderStoreState>((set) => ({
  order: readStoredRoleOrder(),
  setOrder: (nextOrder) => {
    const normalized = nextOrder.map(normalizeRoleKey).filter(Boolean);
    persistRoleOrder(normalized);
    set({ order: normalized });
  },
  resetOrder: () => {
    persistRoleOrder([]);
    set({ order: [] });
  },
}));
