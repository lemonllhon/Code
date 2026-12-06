import { refToString, WORKFLOW_ACTOR_ROLES, WorkflowError } from "./types.js";
import type { PersonaSpec, RunEvent, WorkflowActorRole } from "./types.js";

const WORKFLOW_ACTOR_ROLE_SET = new Set<string>(WORKFLOW_ACTOR_ROLES);

export function normalizePersona(
  name: string | undefined,
  persona: string | PersonaSpec | undefined,
): PersonaSpec {
  const raw: PersonaSpec =
    typeof persona === "string" ? { system: persona } : persona ? { ...persona } : {};
  const base: PersonaSpec = {};
  if (raw.name !== undefined) base.name = raw.name;
  else if (name !== undefined) base.name = name;
  if (raw.system !== undefined) base.system = raw.system;
  if (raw.model !== undefined) base.model = raw.model;
  // 归一化新增策略字段，确保 canonicalJson 在 AmendWorkflow 缓存比对中稳定无噪声。
  if (typeof raw.profile === "string") {
    const trimmed = raw.profile.trim();
    if (trimmed.length > 0) base.profile = trimmed;
  }
  if (typeof raw.readOnly === "boolean") {
    base.readOnly = raw.readOnly;
  }
  if (Array.isArray(raw.writablePaths)) {
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const entry of raw.writablePaths) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      normalized.push(trimmed);
    }
    if (normalized.length > 0) base.writablePaths = normalized;
  }
  if (typeof raw.role === "string" && WORKFLOW_ACTOR_ROLE_SET.has(raw.role)) {
    base.role = raw.role as WorkflowActorRole;
  }
  return base;
}

export function enrichProviderStopPhase(
  error: WorkflowError,
  instancePhases: ReadonlyMap<string, string>,
): WorkflowError {
  const details = error.providerStop;
  if (details === undefined || details.subagent === undefined || details.phase !== undefined) {
    return error;
  }
  const phase = instancePhases.get(details.subagent);
  if (phase === undefined) return error;
  return new WorkflowError(error.code, error.message, {
    providerStop: { ...details, phase },
    cause: (error as { cause?: unknown }).cause,
  });
}

/** Stamp the birth phase on events that do not have an earlier queued event. */
export function stampBirthPhase(event: RunEvent, phases: ReadonlyMap<string, string>): RunEvent {
  if (event.type === "actor-created") {
    const phaseName = phases.get(refToString(event.actor));
    return phaseName === undefined ? event : { ...event, phaseName };
  }
  if (event.type === "node-queued" || (event.type === "node-settled" && event.cached === true)) {
    const phaseName = phases.get(refToString(event.instance));
    return phaseName === undefined ? event : { ...event, phaseName };
  }
  return event;
}
