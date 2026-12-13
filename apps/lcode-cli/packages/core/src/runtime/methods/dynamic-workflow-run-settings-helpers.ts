import type {
  DynamicWorkflowActorModelOverride,
  DynamicWorkflowRunSnapshot,
  ModelCatalogPort,
  WorkflowSettingsAmendMeta,
} from "@lcode/contracts";
import type { ModelSelection } from "@lcode/shared";

export interface RunSettings {
  subagentModel?: string;
  subagentSelection?: ModelSelection;
  sessionSelection?: ModelSelection;
  actorModelOverrides?: DynamicWorkflowActorModelOverride[];
  maxConcurrency?: number;
}

export function fromTo<T>(from: T | undefined, to: T | undefined): { from?: T; to?: T } {
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

export function buildSettingsMessageText(input: {
  name?: string;
  previous: string;
  runId: string;
  superseded: boolean;
  amend: WorkflowSettingsAmendMeta;
  overridesChanged?: "cleared" | "updated";
}): string {
  const changes: string[] = [];
  const model = input.amend.subagentModel;
  if (model !== undefined) {
    changes.push(
      model.to === undefined
        ? "its subagents are back on the session model"
        : `its subagents now run on ${model.to} with ${JSON.stringify(input.amend.subagentSelection?.to?.options ?? {})}`,
    );
  }
  if (input.overridesChanged === "cleared") {
    changes.push("individual actor model overrides are cleared");
  } else if (input.overridesChanged === "updated") {
    changes.push("individual actor model overrides are updated");
  }
  const bound = input.amend.maxConcurrency;
  if (bound !== undefined) {
    changes.push(
      bound.to === undefined
        ? "the limit on subagents at once is removed"
        : `at most ${bound.to} of them run at once`,
    );
  }
  const relation = input.superseded ? "supersedes" : "takes over from";
  return [
    `Changed the settings of workflow run ${input.previous}${input.name === undefined ? "" : ` ("${input.name}")`} from the GUI: ${changes.join("; ")}.`,
    `The same script continues as run ${input.runId}, which ${relation} run ${input.previous} and imports everything run ${input.previous} finished as cache.`,
    "Progress and results arrive as background notifications; do not amend, resume or restart it.",
  ].join(" ");
}

export function runSettingsOfSnapshot(snapshot: DynamicWorkflowRunSnapshot): RunSettings {
  return {
    ...(snapshot.subagentModel === undefined ? {} : { subagentModel: snapshot.subagentModel }),
    ...(snapshot.subagentSelection === undefined
      ? {}
      : { subagentSelection: snapshot.subagentSelection }),
    ...(snapshot.sessionSelection === undefined
      ? {}
      : { sessionSelection: snapshot.sessionSelection }),
    ...(snapshot.actorModelOverrides === undefined
      ? {}
      : { actorModelOverrides: snapshot.actorModelOverrides }),
    ...(snapshot.maxConcurrency === undefined ? {} : { maxConcurrency: snapshot.maxConcurrency }),
  };
}

export function isAvailableWorkflowSelection(
  selection: ModelSelection,
  catalog: ModelCatalogPort | undefined,
): boolean {
  const entry = catalog
    ?.listModels()
    .find(
      (candidate) =>
        candidate.providerId === selection.providerId &&
        candidate.modelId === selection.modelId &&
        candidate.disabledReason === undefined,
    );
  if (entry === undefined) return false;
  const level = selection.options?.reasoningLevel;
  const speed = selection.options?.speed;
  return (
    (level === undefined || entry.reasoningLevels.includes(level)) &&
    (speed === undefined ||
      (entry.speeds ?? (entry.defaultSpeed ? [entry.defaultSpeed] : [])).includes(speed))
  );
}
