import { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcwIcon } from "lucide-react";
import { completeNewModelSelection } from "@lcode/provider";
import type { ModelSelectionView } from "@lcode/services";
import { modelSelectionSchema, LCODE_AGENT_PROVIDER, type ModelSelection } from "@lcode/shared";
import { ThoughtLevelCycleControl } from "@/features/composer/toolbar/ThoughtLevelCycleControl.js";
import {
  ModelSpeedControl,
  shouldShowModelSpeedControl,
} from "@/features/composer/toolbar/ModelSpeedControl.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { useModelSelectionView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  buildRegistryModelSelectGroups,
  resolveModelDisplayName,
} from "@/features/settings/providers/model/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/features/settings/providers/model/modelThoughtOption.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import {
  ModelConfigSelect,
  type ModelSelectGroupItem,
} from "@/features/composer/ModelConfigSelect.js";

const INHERIT_VALUE = "workflow-approval:inherit";
const MODEL_ITEM_NEVER_LOCKED = () => false;

export interface WorkflowActorLaneScriptModel {
  providerId: string;
  modelId: string;
  reasoningLevel?: string;
  speed?: string;
}

export interface WorkflowActorLane {
  id: string;
  label: string;
  profile?: string;
  role?: "implement" | "review" | "investigate" | "plan" | "summarize";
  readOnly?: boolean;
  scriptModel?: WorkflowActorLaneScriptModel;
}

export function WorkflowActorModelOverridesEditor({
  lanes,
  onModifiedInputChange,
  raw,
  requestId,
  workspacePath,
}: {
  lanes: readonly WorkflowActorLane[];
  onModifiedInputChange: (input: unknown) => void;
  raw: unknown;
  requestId: string;
  workspacePath?: string;
}) {
  const { intl } = useLCodeIntl();
  const modelRead = useModelSelectionView(workspacePath ?? "");
  const view = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const groups = useMemo(
    () => (view === null ? [] : buildRegistryModelSelectGroups(LCODE_AGENT_PROVIDER, view)),
    [view],
  );
  const [draft, setDraft] = useState<Map<string, ModelSelection>>(() => readOverrides(raw));

  useEffect(() => {
    setDraft(readOverrides(raw));
  }, [raw, requestId]);

  const update = (siteId: string, selection: ModelSelection | undefined) => {
    const next = new Map(draft);
    if (selection === undefined) next.delete(siteId);
    else next.set(siteId, selection);
    setDraft(next);
    onModifiedInputChange(withOverrides(raw, lanes, next));
  };

  if (lanes.length === 0) return null;
  return (
    <section className="space-y-1.5" data-testid="workflow-actor-model-overrides">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <h3 className="text-ui-sm font-medium text-foreground-subtle">
          {intl.formatMessage({ id: "chat.permission.workflow.actorModels" })}
        </h3>
        <span className="text-ui-xs text-foreground-subtlest">
          {intl.formatMessage(
            { id: "chat.permission.workflow.actorModels.changed" },
            { count: draft.size },
          )}
        </span>
      </div>
      <div className="max-h-52 divide-y divide-border overflow-y-auto border-y border-border">
        {lanes.map((lane) => (
          <WorkflowActorModelRow
            key={lane.id}
            groups={groups}
            lane={lane}
            onChange={(selection) => update(lane.id, selection)}
            selection={draft.get(lane.id)}
            view={view}
          />
        ))}
      </div>
      {modelRead.state.status === "error" ? (
        <p className="text-ui-xs text-warning" role="status">
          {intl.formatMessage({ id: "chat.permission.workflow.actorModels.unavailable" })}
        </p>
      ) : null}
    </section>
  );
}

export function WorkflowActorModelRow({
  compact = false,
  groups,
  lane,
  onChange,
  selection,
  view,
}: {
  compact?: boolean;
  groups: ReturnType<typeof buildRegistryModelSelectGroups>;
  lane: WorkflowActorLane;
  onChange: (selection: ModelSelection | undefined) => void;
  selection: ModelSelection | undefined;
  view: ModelSelectionView | null;
}) {
  const { id: siteId, label } = lane;
  const { intl } = useLCodeIntl();
  const thoughtTriggerRef = useRef<HTMLSpanElement | null>(null);
  const [thoughtOpen, setThoughtOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const rawInheritLabel = intl.formatMessage({
    id: "chat.permission.workflow.actorModels.inherit",
  });
  const baselineLabel = useMemo(() => {
    if (lane.scriptModel !== undefined) {
      const scriptValue = encodeCustomModelValue(
        lane.scriptModel.providerId,
        lane.scriptModel.modelId,
      );
      const display = resolveModelDisplayName(groups, scriptValue) ?? lane.scriptModel.modelId;
      return intl.formatMessage(
        { id: "chat.permission.workflow.actorModels.scriptBaseline" },
        { model: display },
      );
    }
    if (lane.profile !== undefined) {
      return intl.formatMessage(
        { id: "chat.permission.workflow.actorModels.profileBaseline" },
        { profile: lane.profile },
      );
    }
    return rawInheritLabel;
  }, [groups, intl, lane.profile, lane.scriptModel, rawInheritLabel]);
  const inheritItem = useMemo<ModelSelectGroupItem>(
    () => ({ key: `${siteId}:inherit`, value: INHERIT_VALUE, name: baselineLabel }),
    [baselineLabel, siteId],
  );
  const leadingItems = useMemo(() => [inheritItem], [inheritItem]);
  const value =
    selection === undefined
      ? INHERIT_VALUE
      : encodeCustomModelValue(selection.providerId, selection.modelId);
  const activeTriggerLabel = useMemo(() => {
    if (selection === undefined) return baselineLabel;
    return resolveModelDisplayName(groups, value) ?? selection.modelId;
  }, [baselineLabel, groups, selection, value]);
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

  const effectiveReadOnly = lane.readOnly === true || lane.profile === "Explore";

  return (
    <div
      className={
        compact
          ? "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1 py-2"
          : "grid min-w-0 grid-cols-[minmax(7rem,0.85fr)_minmax(10rem,1.25fr)_auto] items-center gap-2 py-2"
      }
      data-testid={`workflow-actor-row-${siteId}`}
    >
      <div
        className={
          compact
            ? "col-span-2 flex min-w-0 items-center gap-1"
            : "flex min-w-0 flex-wrap items-center gap-1"
        }
      >
        <span className="truncate text-ui-sm text-foreground-subtle" title={label}>
          {label}
        </span>
        {lane.role === undefined ? null : (
          <span
            className="shrink-0 rounded border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle"
            data-testid={`workflow-actor-role-badge-${siteId}`}
          >
            {intl.formatMessage({ id: `chat.workflow.roleBadge.${lane.role}` })}
          </span>
        )}
        {effectiveReadOnly ? (
          <span
            className="shrink-0 rounded border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtlest"
            data-testid={`workflow-actor-readonly-badge-${siteId}`}
          >
            {intl.formatMessage({ id: "chat.workflow.badge.readOnly" })}
          </span>
        ) : null}
        {lane.profile === undefined ? null : (
          <span
            className="shrink-0 rounded border border-border/70 bg-surface px-1.5 py-0.5 font-mono text-ui-xs text-foreground-subtlest"
            data-testid={`workflow-actor-profile-badge-${siteId}`}
          >
            {lane.profile}
          </span>
        )}
      </div>
      <ModelConfigSelect
        modelGroups={groups}
        normalizedValue={value}
        triggerLabel={activeTriggerLabel}
        showManageModelsAction={false}
        lockReasonMessage=""
        isItemLocked={MODEL_ITEM_NEVER_LOCKED}
        onValueChange={(next) => {
          if (next === INHERIT_VALUE) {
            onChange(undefined);
            return;
          }
          if (view === null) return;
          const picked = parseModelPickerValue(next);
          const completed = completeNewModelSelection(view, picked);
          if (completed !== undefined) onChange(completed);
        }}
        leadingItems={leadingItems}
        contentSide="bottom"
        contentAlign="start"
        focusSelectorOnClose={null}
        labelVisibilityClassName="inline-flex min-w-0"
        triggerClassName="h-7 w-full min-w-0 justify-between rounded-md border border-input-border bg-input px-2 text-foreground"
        triggerLabelClassName="inline-flex min-w-0 flex-1 truncate text-left"
        triggerTestId={`workflow-actor-model-${siteId}`}
        disabled={view === null}
      />
      <div className="flex min-w-[4rem] items-center justify-end gap-0.5">
        {thoughtOption === null ? null : (
          <ThoughtLevelCycleControl
            intl={intl}
            option={thoughtOption}
            provider={LCODE_AGENT_PROVIDER}
            onCurrentValueCommit={(level) => setOption("reasoningLevel", level)}
            showInvalidCurrentValue
            disabled={false}
            open={thoughtOpen}
            onOpenChange={setThoughtOpen}
            triggerRef={thoughtTriggerRef}
            restoreFocusSelector={null}
            labelVisibilityClassName="sr-only"
            triggerClassName="h-7 shrink-0 rounded-md px-1.5"
            onValueChange={(level) => setOption("reasoningLevel", level)}
          />
        )}
        {selection !== undefined && shouldShowModelSpeedControl(speeds) ? (
          <ModelSpeedControl
            values={speeds}
            value={selection.options?.speed ?? speeds[0] ?? ""}
            disabled={false}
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
              className="size-7 p-0"
              onClick={() => onChange(undefined)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          </ControlHintTooltip>
        )}
      </div>
    </div>
  );
}

function readOverrides(raw: unknown): Map<string, ModelSelection> {
  const result = new Map<string, ModelSelection>();
  if (!isRecord(raw) || !Array.isArray(raw.actor_model_overrides)) return result;
  for (const item of raw.actor_model_overrides) {
    if (!isRecord(item) || typeof item.siteId !== "string") continue;
    const parsed = modelSelectionSchema.safeParse(item.selection);
    if (parsed.success) result.set(item.siteId, parsed.data);
  }
  return result;
}

function withOverrides(
  raw: unknown,
  lanes: readonly WorkflowActorLane[],
  overrides: ReadonlyMap<string, ModelSelection>,
): Record<string, unknown> {
  const next = isRecord(raw) ? { ...raw } : {};
  const values = lanes.flatMap((lane) => {
    const selection = overrides.get(lane.id);
    return selection === undefined ? [] : [{ siteId: lane.id, selection }];
  });
  if (values.length === 0) delete next.actor_model_overrides;
  else next.actor_model_overrides = values;
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
