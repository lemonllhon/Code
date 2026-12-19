import type { WorkflowActorModelOverride, WorkflowRunActor } from "@lcode/shared/lcode-protocol-v4";
import type { ModelSelection } from "@lcode/shared/model-selection";

type Target = Omit<WorkflowActorModelOverride, "selection">;
type ActorRow = Target & { id: string; label: string; selection?: ModelSelection };

function matchesTarget(a: Target, b: Target) {
  return a.siteId === b.siteId && a.ordinal === b.ordinal && a.name === b.name;
}

/** 已审批的站点会影响未来实例；单独编辑一个并行实例不能删掉站点默认值或未投影的覆盖。 */
export function workflowRunActorTargets(
  actors: readonly WorkflowRunActor[],
  overrides: readonly WorkflowActorModelOverride[] = [],
): ActorRow[] {
  const rows: ActorRow[] = overrides.map((override) => {
    const { siteId, name, ordinal } = override;
    const target = siteId ?? name ?? "";
    const actor = actors.find(
      (candidate) =>
        candidate.siteId === siteId && (ordinal === undefined || ordinal === candidate.ordinal),
    );
    const label = name ?? actor?.name ?? target;
    return {
      ...override,
      id: target + "@" + (ordinal ?? "*"),
      label: label + (ordinal === undefined ? " · " + target + " *" : " #" + ordinal),
    };
  });
  for (const { siteId, ordinal, name } of actors) {
    if (rows.some((row) => matchesTarget(row, { siteId, ordinal }))) continue;
    rows.push({
      siteId,
      ordinal,
      id: siteId + "@" + ordinal,
      label: (name ?? siteId) + " #" + ordinal,
    });
  }
  return rows;
}

export function replaceActorOverride(
  overrides: readonly WorkflowActorModelOverride[] = [],
  target: Target,
  selection: ModelSelection | undefined,
): WorkflowActorModelOverride[] {
  const index = overrides.findIndex((override) => matchesTarget(override, target));
  if (selection === undefined) return overrides.filter((_, at) => at !== index);
  const next = [...overrides];
  const { siteId, name, ordinal } = target;
  next[index < 0 ? next.length : index] = {
    ...(siteId === undefined ? {} : { siteId }),
    ...(name === undefined ? {} : { name }),
    ...(ordinal === undefined ? {} : { ordinal }),
    selection,
  };
  return next;
}
