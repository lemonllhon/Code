import type { WorkflowRoleModelSelectionOverrides } from "@lcode/shared";
import type { AgentProfile, BuiltInSubagentModelSelectionOverrides } from "./profile.js";

const MAX_ROSTER_ROLES = 32;
const MAX_DESCRIPTION_CHARS = 160;

export interface LiveRoleRosterSnapshot {
  profiles: readonly AgentProfile[];
  autoRoleDelegation: boolean;
  builtInModelSelectionOverrides?: BuiltInSubagentModelSelectionOverrides;
  workflowRoleModelSelectionOverrides?: WorkflowRoleModelSelectionOverrides;
}

function isProfileReadOnly(profile: AgentProfile): boolean {
  const disallowed = new Set(profile.disallowedTools ?? []);
  if (disallowed.has("Edit") && disallowed.has("Write")) {
    return true;
  }
  if (profile.tools && !profile.tools.includes("*")) {
    const allowed = new Set(profile.tools);
    return !allowed.has("Edit") && !allowed.has("Write");
  }
  return false;
}

function formatCompactDescription(text: string): string {
  const singleLine = text.replace(/\s+/gu, " ").trim();
  if (singleLine.length <= MAX_DESCRIPTION_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd()}…`;
}

/**
 * 构造 KV-Cache 安全的 turn-local 角色协作提示（作为 runtime_local overlay 注入，不改写 system 前缀）。
 * - 没有任何非内置专业角色启用时返回 null，保持零额外 Token 开销；
 * - autoRoleDelegation=true 时提供角色路由表与并行分工边界；
 * - autoRoleDelegation=false 时明确暂停自动委派，仅响应显式 @角色名 或用户明确多智能体要求。
 */
export function buildRoleTeamRosterOverlay(input: {
  profiles: readonly AgentProfile[];
  autoRoleDelegation: boolean;
}): string | null {
  const specialists = input.profiles
    .filter((profile) => profile.source !== "built-in")
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, MAX_ROSTER_ROLES);

  if (specialists.length === 0) {
    return null;
  }

  if (!input.autoRoleDelegation) {
    const names = specialists.map((profile) => profile.name).join(", ");
    return [
      "# Role team policy (manual mode)",
      "Automatic multi-role delegation is OFF for this session.",
      `Handle tasks directly as the main agent unless the user explicitly mentions a role (@name) or asks for multi-agent delegation. Available specialist roles if explicitly requested: ${names}.`,
    ].join("\n");
  }

  const rows = specialists.map((profile) => {
    const badge = isProfileReadOnly(profile) ? " [read-only]" : "";
    const description = formatCompactDescription(profile.description);
    return `- ${profile.name}${badge}: ${description}`;
  });

  return [
    "# Specialist role team (auto-delegation enabled)",
    'When a software engineering task has 2 or more independent, parallelizable workstreams worth splitting, proactively delegate to matching specialist roles via `Agent` (`subagent_type: "<name>"`) or `CreateWorkflow`. Handle simple Q&A, small edits, or tightly sequential single-step tasks directly.',
    "Collaboration rules:",
    "- Inherit the current session model and reasoning level by default unless the user specifies otherwise.",
    "- Specify exact goals, `writablePaths`, constraints, and acceptance criteria; keep at most one writer per file at a time; treat `[read-only]` roles as analysis/review only.",
    "- Integrate changes, resolve conflicts, run verification, and report concrete results and gaps directly to the user.",
    "Available specialist roles:",
    ...rows,
  ].join("\n");
}
