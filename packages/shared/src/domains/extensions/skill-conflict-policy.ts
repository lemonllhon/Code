import { z } from "zod";

export const SKILL_CONFLICT_STRATEGIES = ["workspace-first", "user-first", "plugin-first"] as const;

export type SkillConflictStrategy = (typeof SKILL_CONFLICT_STRATEGIES)[number];
export const skillConflictStrategySchema = z.enum(SKILL_CONFLICT_STRATEGIES);

export const skillConflictPolicySchema = z.object({
  strategy: skillConflictStrategySchema.default("workspace-first"),
  /** 按小写技能名保存显式胜出路径（统一正斜杠），优先级高于 strategy。 */
  preferredPaths: z.record(z.string(), z.string().min(1)).default({}),
});

export type SkillConflictPolicy = z.infer<typeof skillConflictPolicySchema>;

export const DEFAULT_SKILL_CONFLICT_POLICY: SkillConflictPolicy = {
  strategy: "workspace-first",
  preferredPaths: {},
};

export interface SkillConflictCandidate {
  id?: string;
  name: string;
  path: string;
  scope: "workspace" | "user" | "plugin";
  pluginName?: string;
}

export interface SkillNameConflictGroup<T extends SkillConflictCandidate = SkillConflictCandidate> {
  nameKey: string;
  displayName: string;
  candidates: T[];
  winnerPath: string;
  resolvedBy: "pinned" | "strategy";
}

const SCOPE_ORDER_BY_STRATEGY: Readonly<
  Record<SkillConflictStrategy, readonly ("workspace" | "user" | "plugin")[]>
> = {
  "workspace-first": ["workspace", "user", "plugin"],
  "user-first": ["user", "workspace", "plugin"],
  "plugin-first": ["plugin", "workspace", "user"],
};

export function normalizeSkillConflictPath(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/").replace(/\/+$/u, "");
  return /^[a-zA-Z]:\//u.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function normalizeSkillConflictNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function resolvePreferredSkillCandidate<T extends SkillConflictCandidate>(
  candidates: readonly T[],
  policy: SkillConflictPolicy = DEFAULT_SKILL_CONFLICT_POLICY,
): { winner: T; resolvedBy: "pinned" | "strategy" } | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return { winner: candidates[0]!, resolvedBy: "strategy" };

  const nameKey = normalizeSkillConflictNameKey(candidates[0]!.name);
  const pinnedRaw = policy.preferredPaths[nameKey];
  if (pinnedRaw) {
    const pinnedNorm = normalizeSkillConflictPath(pinnedRaw);
    const pinnedMatch = candidates.find(
      (item) => normalizeSkillConflictPath(item.path) === pinnedNorm,
    );
    if (pinnedMatch) {
      return { winner: pinnedMatch, resolvedBy: "pinned" };
    }
  }

  const order =
    SCOPE_ORDER_BY_STRATEGY[policy.strategy] ?? SCOPE_ORDER_BY_STRATEGY["workspace-first"];
  const sorted = [...candidates].sort((a, b) => {
    const rankDiff = order.indexOf(a.scope) - order.indexOf(b.scope);
    if (rankDiff !== 0) return rankDiff;
    return normalizeSkillConflictPath(a.path).localeCompare(normalizeSkillConflictPath(b.path));
  });
  return { winner: sorted[0]!, resolvedBy: "strategy" };
}

export function detectSkillNameConflicts<T extends SkillConflictCandidate>(
  skills: readonly T[],
  policy: SkillConflictPolicy = DEFAULT_SKILL_CONFLICT_POLICY,
): SkillNameConflictGroup<T>[] {
  const byName = new Map<string, T[]>();
  for (const skill of skills) {
    const key = normalizeSkillConflictNameKey(skill.name);
    if (!key) continue;
    const list = byName.get(key) ?? [];
    list.push(skill);
    byName.set(key, list);
  }

  const groups: SkillNameConflictGroup<T>[] = [];
  for (const [nameKey, candidates] of byName.entries()) {
    if (candidates.length < 2) continue;
    const resolved = resolvePreferredSkillCandidate(candidates, policy);
    if (!resolved) continue;
    groups.push({
      nameKey,
      displayName: resolved.winner.name,
      candidates,
      winnerPath: resolved.winner.path,
      resolvedBy: resolved.resolvedBy,
    });
  }

  return groups.sort((a, b) => a.nameKey.localeCompare(b.nameKey));
}
