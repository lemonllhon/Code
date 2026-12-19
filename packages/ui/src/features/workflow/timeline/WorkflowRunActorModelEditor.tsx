import type { ModelSelectionView } from "@lcode/services";
import type { WorkflowRunState } from "@lcode/shared/lcode-protocol-v4";
import type { ModelSelectGroup } from "@/features/composer/ModelConfigSelect.js";
import { WorkflowActorModelRow } from "../components/WorkflowActorModelOverridesEditor.js";
import { WorkflowRunActorOverridesField } from "./WorkflowRunActorOverridesField.js";
import { replaceActorOverride, workflowRunActorTargets } from "./workflowRunActorTargets.js";
import type { WorkflowRunSettingsDraft } from "./workflowRunSettings.js";

export function WorkflowRunActorModelEditor({
  run,
  draft,
  groups,
  view,
  showImpact,
  disabled,
  onChange,
}: {
  run: WorkflowRunState;
  draft: WorkflowRunSettingsDraft;
  groups: ModelSelectGroup[];
  view: ModelSelectionView | null;
  showImpact: boolean;
  disabled: boolean;
  onChange: (value: WorkflowRunSettingsDraft) => void;
}) {
  const rows = workflowRunActorTargets(run.actors, draft.actorModelOverrides);
  return (
    <WorkflowRunActorOverridesField
      checked={draft.clearActorOverrides === true}
      count={run.actorModelOverrides?.length ?? 0}
      disabled={disabled}
      showImpact={showImpact}
      onCheckedChange={(clearActorOverrides) => onChange({ ...draft, clearActorOverrides })}
    >
      {rows.length ? (
        <div className="max-h-48 divide-y divide-border overflow-y-auto">
          {rows.map((row) => (
            <WorkflowActorModelRow
              compact
              key={row.id}
              lane={row}
              groups={groups}
              view={view}
              selection={row.selection}
              onChange={(selection) =>
                onChange({
                  ...draft,
                  actorModelOverrides: replaceActorOverride(
                    draft.actorModelOverrides,
                    row,
                    selection,
                  ),
                })
              }
            />
          ))}
        </div>
      ) : null}
    </WorkflowRunActorOverridesField>
  );
}
