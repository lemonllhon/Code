// ============================================================
// Workflow Actor Deterministic Role Policy Mixins
// ============================================================
// 按角色确定性附加工程/调查/摘要约束，避免脚本作者每次手写重复 prompt，
// 同时确保 Caveman 精炼约束仅作用于面向交付的 summarize 角色，不破坏内部证据完整性。

export const WORKFLOW_ACTOR_ROLES = [
  "implement",
  "review",
  "investigate",
  "plan",
  "summarize",
] as const;

export type WorkflowActorRole = (typeof WORKFLOW_ACTOR_ROLES)[number];

const WORKFLOW_ACTOR_ROLE_SET = new Set<string>(WORKFLOW_ACTOR_ROLES);

export function isWorkflowActorRole(value: unknown): value is WorkflowActorRole {
  return typeof value === "string" && WORKFLOW_ACTOR_ROLE_SET.has(value);
}

const ROLE_POLICY_TEXT: Record<WorkflowActorRole, string> = {
  implement: [
    "# Role policy (implement)",
    "- Follow minimal root-cause engineering (Ponytail): understand the real flow first, reuse existing helpers/stdlib/types before writing new abstractions, and prefer the smallest clean diff that solves the root cause.",
    "- Avoid speculative scaffolding, unrequested config knobs, or duplicate state owners.",
    "- Run the exact verification checks requested (or the smallest meaningful test/typecheck covering your change) and report actual outcomes truthfully.",
  ].join("\n"),
  review: [
    "# Role policy (review)",
    "- Perform evidence-backed inspection only: cite concrete `path:line` references for every finding.",
    "- Separate confirmed defects (with reproduction or direct code trace) from unverified hypotheses.",
    "- Flag real correctness, concurrency, boundary, or security bugs rather than stylistic bikeshedding or speculative refactors.",
  ].join("\n"),
  investigate: [
    "# Role policy (investigate)",
    "- Trace callers, data flow, and runtime ownership end-to-end before concluding.",
    "- Return concise, structured facts grounded in exact `path:line` locations and distinguish confirmed causes from open unknowns.",
    "- Stay within read-only inspection; do not propose or perform speculative edits.",
  ].join("\n"),
  plan: [
    "# Role policy (plan)",
    "- Design the minimal architecture that satisfies requirements with a single state owner per concern.",
    "- Explicitly specify module boundaries, disjoint `writablePaths` for parallel implementers when applicable, and concrete verification steps.",
    "- Reject unnecessary abstractions and duplicate write paths.",
  ].join("\n"),
  summarize: [
    "# Role policy (summarize)",
    "- Deliver an ultra-concise, high-signal final summary (Caveman clarity): drop pleasantries, hedging, and filler.",
    "- Preserve every technical fact verbatim: exact file paths, symbol names, CLI commands, error strings, counts, and negative qualifiers (`not`, `never`, `only`, `failed`).",
    "- Never omit caveats, failures, or unrun checks to make the summary look cleaner.",
  ].join("\n"),
};

/** 返回给定工作流 actor 角色的确定性策略段；缺席或未知角色返回 undefined。 */
export function buildWorkflowActorRoleMixin(
  role: WorkflowActorRole | undefined,
): string | undefined {
  if (!role || !WORKFLOW_ACTOR_ROLE_SET.has(role)) return undefined;
  return ROLE_POLICY_TEXT[role];
}
