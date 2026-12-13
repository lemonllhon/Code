import { useMemo, useRef, useState } from "react";
import { RotateCcwIcon } from "lucide-react";
import { completeNewModelSelection } from "@lcode/provider";
import { LCODE_AGENT_PROVIDER, type ModelSelection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  ModelConfigSelect,
  type ModelSelectGroupItem,
} from "@/features/composer/ModelConfigSelect.js";
import {
  ModelSpeedControl,
  shouldShowModelSpeedControl,
} from "@/features/composer/toolbar/ModelSpeedControl.js";
import { ThoughtLevelCycleControl } from "@/features/composer/toolbar/ThoughtLevelCycleControl.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { useModelSelectionView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/features/settings/providers/model/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/features/settings/providers/model/modelThoughtOption.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

const INHERIT_LAUNCH_MODEL = "saved-workflow-launch:inherit";
const MODEL_NEVER_LOCKED = () => false;

export function SavedWorkflowLaunchModelField({
  disabled = false,
  onChange,
  remoteSessionId,
  selection,
  workspaceIdentity,
  workspacePath,
}: {
  disabled?: boolean;
  onChange: (selection: ModelSelection | undefined) => void;
  remoteSessionId?: string;
  selection: ModelSelection | undefined;
  workspaceIdentity?: string;
  workspacePath?: string;
}) {
  const { intl } = useLCodeIntl();
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const thoughtTriggerRef = useRef<HTMLSpanElement | null>(null);

  const modelRead = useModelSelectionView(workspacePath ?? "", remoteSessionId, workspaceIdentity);
  const view = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const groups = useMemo(
    () =>
      view === null
        ? []
        : buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, view, {
            apiKeyLabel: intl.formatMessage({ id: "settings.modelProvider.apiKey" }),
          }),
    [intl, view],
  );

  const inheritLabel = intl.formatMessage({ id: "workflows.hub.launch.subagentModel.inherit" });
  const leadingItems = useMemo<ModelSelectGroupItem[]>(
    () => [
      { key: "saved-workflow-launch:inherit", value: INHERIT_LAUNCH_MODEL, name: inheritLabel },
    ],
    [inheritLabel],
  );

  const value =
    selection === undefined
      ? INHERIT_LAUNCH_MODEL
      : encodeCustomModelValue(selection.providerId, selection.modelId);

  const triggerLabel = useMemo(() => {
    if (selection === undefined) return inheritLabel;
    return resolveModelDisplayName(groups, value) ?? selection.modelId;
  }, [groups, inheritLabel, selection, value]);

  const thoughtOption =
    selection === undefined || view === null
      ? null
      : resolveModelThoughtOption({
          modelSelectionView: view,
          providerId: selection.providerId,
          modelId: selection.modelId,
          ...(selection.options?.reasoningLevel === undefined
            ? {}
            : { currentValue: selection.options.reasoningLevel }),
        });

  const speeds =
    selection === undefined || view === null
      ? []
      : (view.providers
          .find((provider) => provider.providerId === selection.providerId)
          ?.models.find((model) => model.modelId === selection.modelId)?.config.optionSpecs.speed
          ?.values ?? []);

  const setOption = (key: "reasoningLevel" | "speed", next: string) => {
    if (selection === undefined) return;
    onChange({ ...selection, options: { ...selection.options, [key]: next } });
  };

  return (
    <div className="flex flex-col gap-1.5" data-testid="saved-workflow-launch-model-field">
      <span className="text-ui-base font-medium text-foreground">
        {intl.formatMessage({ id: "workflows.hub.launch.subagentModel.label" })}
      </span>
      <div className="flex min-w-0 items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <ModelConfigSelect
            modelGroups={groups}
            normalizedValue={value}
            triggerLabel={triggerLabel}
            showManageModelsAction={false}
            lockReasonMessage=""
            isItemLocked={MODEL_NEVER_LOCKED}
            onValueChange={(next) => {
              if (next === INHERIT_LAUNCH_MODEL) {
                onChange(undefined);
                return;
              }
              const picked = parseModelPickerValue(next);
              const completed =
                view === null ? picked : (completeNewModelSelection(view, picked) ?? picked);
              onChange(completed);
            }}
            leadingItems={leadingItems}
            contentSide="bottom"
            contentAlign="start"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName="h-9 w-full min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 text-foreground"
            triggerLabelClassName="inline-flex min-w-0 flex-1 truncate text-left"
            triggerTestId="saved-workflow-launch-model-trigger"
            disabled={disabled || view === null}
          />
        </div>
        {thoughtOption === null ? null : (
          <ThoughtLevelCycleControl
            intl={intl}
            option={thoughtOption}
            provider={LCODE_AGENT_PROVIDER}
            onCurrentValueCommit={(level) => setOption("reasoningLevel", level)}
            showInvalidCurrentValue
            disabled={disabled}
            open={thoughtOpen}
            onOpenChange={setThoughtOpen}
            triggerRef={thoughtTriggerRef}
            restoreFocusSelector={null}
            labelVisibilityClassName="sr-only"
            triggerClassName="h-9 shrink-0 rounded-lg px-2"
            onValueChange={(level) => setOption("reasoningLevel", level)}
          />
        )}
        {selection !== undefined && shouldShowModelSpeedControl(speeds) ? (
          <ModelSpeedControl
            values={speeds}
            value={selection.options?.speed ?? speeds[0] ?? ""}
            disabled={disabled}
            open={speedOpen}
            onOpenChange={setSpeedOpen}
            onValueChange={(speed) => setOption("speed", speed)}
            intl={intl}
          />
        ) : null}
        {selection === undefined ? null : (
          <ControlHintTooltip
            title={intl.formatMessage({ id: "chat.permission.workflow.actorModels.reset" })}
          >
            <Button
              aria-label={intl.formatMessage({ id: "chat.permission.workflow.actorModels.reset" })}
              className="size-9 shrink-0 p-0"
              disabled={disabled}
              onClick={() => onChange(undefined)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <RotateCcwIcon className="size-4" />
            </Button>
          </ControlHintTooltip>
        )}
      </div>
    </div>
  );
}
