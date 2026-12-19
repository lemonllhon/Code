import type { WorkflowRoleModelSelectionOverrides } from "@lcode/shared";
import {
  isCoreBuiltInSubagentName,
  isStrictReadOnlyRole,
} from "@lcode/shared/specialist-role-presets";
import type { AgentProfile, BuiltInSubagentModelSelectionOverrides } from "./profile.js";

const MAX_ROSTER_ROLES = 32;
const MAX_DESCRIPTION_CHARS = 160;
const ROUTING_HINTS = new Map([
  ["reviewer", "Audit defects, security and regressions independently."],
  ["researcher", "Verify documentation, versions and options."],
  ["architect", "Resolve cross-module ownership and contracts."],
  ["tester", "Omit writable_paths for verification. For authoring, list individual test files."],
]);

export interface LiveRoleRosterSnapshot {
  modelPlanPolicy?: import("@lcode/shared").ModelPlanPolicy;
  teamRestricted?: boolean;
  profiles: readonly AgentProfile[];
  autoRoleDelegation: boolean;
  builtInModelSelectionOverrides?: BuiltInSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides?: WorkflowRoleModelSelectionOverrides;
}

export interface SubagentRuntimeConfig extends Partial<LiveRoleRosterSnapshot> {
  enabled?: boolean;
  inactivityTimeoutMs?: number;
  autoBackgroundMs?: number;
  backgroundBashMaxMs?: number;
  waveCoalesceMaxWaitMs?: number;
  maxTurns?: number;
  outputRootDir?: string;
  readLiveRoleRoster?: () => Promise<LiveRoleRosterSnapshot>;
}

function formatCompactDescription(text: string): string {
  const singleLine = text.replace(/\s+/gu, " ").trim();
  if (singleLine.length <= MAX_DESCRIPTION_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

// 每轮只追加变化后的策略。即使没有专业角色也要覆盖旧的自动委派提示。
export function buildRoleTeamRosterOverlay(input: {
  profiles: readonly AgentProfile[];
  autoRoleDelegation: boolean;
}): string {
  const deduped = new Map<string, AgentProfile>();
  for (const profile of input.profiles) {
    if (isCoreBuiltInSubagentName(profile.name)) continue;
    const key = profile.name.trim().toLowerCase();
    if (!key) continue;
    deduped.set(key, profile);
  }
  const specialists = [...deduped.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  );

  if (!input.autoRoleDelegation || specialists.length === 0) {
    const names = specialists.map((profile) => profile.name).join(", ");
    return [
      "# Role team policy (manual mode)",
      "Handle tasks directly unless the user explicitly requests an available role or multi-agent delegation. Honor single-agent requests.",
      names ? `Available specialist roles: ${names}.` : "No specialist roles are enabled.",
    ].join("\n");
  }

  const rows = specialists.map((profile, index) => {
    const badge = isStrictReadOnlyRole(profile) ? " [read-only]" : "";
    if (index >= MAX_ROSTER_ROLES) return `- ${profile.name}${badge}`;
    // 仅给当前启用的内置角色补充路由，避免禁用或同名覆写后仍推荐旧职责。
    const hint = profile.source === "built-in" ? ROUTING_HINTS.get(profile.name) : undefined;
    const description = formatCompactDescription(profile.description);
    return `- ${profile.name}${badge}: ${description}${hint ? " " + hint : ""}`;
  });

  return [
    "# Specialist role team (auto-delegation enabled)",
    'Honor single-agent requests and explicit role or multi-agent requests. Otherwise proactively use `Agent` (`subagent_type: "<name>"`) only for software tasks with 2 or more independent, parallelizable workstreams worth splitting. Handle simple questions, small edits and sequential tasks directly.',
    "Collaboration rules:",
    "- Inherit the current session model and reasoning level by default unless the user or role override specifies otherwise.",
    "- Routing discipline: use Explore for pure codebase search. Match the work to an enabled role below. Agree on shared contracts before parallel implementation and run independent checks only when useful.",
    "- Specify exact goals, `writable_paths`, constraints, and acceptance criteria; keep at most one writer per file at a time; treat `[read-only]` roles as analysis/review only.",
    "- Subagents report directly to the main agent and do not delegate further; integrate changes, resolve conflicts, run verification, and report concrete results and gaps.",
    "Available specialist roles:",
    ...rows,
  ].join("\n");
}
