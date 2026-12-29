import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  HardDriveIcon,
  MicIcon,
  PlusIcon,
  RefreshCwIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { SettingsBadge, SettingsGroupCard } from "@/features/settings/shell/SettingsPageParts.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  useOptionalVoiceInputAdapter,
  useVoiceInputSupported,
} from "../model/VoiceInputAdapterContext.js";
import { isPaidVoiceChannel, resolveVoicePrioritySummary } from "../model/voiceInputDefaults.js";
import { focusVoiceInputSettingsCard } from "../model/voiceInputNavigation.js";
import {
  addSettingsCardTargetListener,
  consumePendingSettingsCardTarget,
} from "@/features/settings/shell/model/settingsCardIntent.js";
import { useVoiceInputStore } from "../model/voiceInputStore.js";
import type { VoiceChannelConfig } from "../model/voiceInputTypes.js";
import { useVoiceSettingsActions } from "./useVoiceSettingsActions.js";
import { VoiceChannelDialog } from "./VoiceChannelDialog.js";
import { VoiceDockerComposeDialog } from "./VoiceDockerComposeDialog.js";
import { VoiceInputChannelRow } from "./VoiceInputChannelRow.js";
import { VoiceInputEnableRow } from "./VoiceInputEnableRow.js";
import { VoiceLocalModelsDialog } from "./VoiceLocalModelsDialog.js";
import { VoicePaidProbeConfirmDialog } from "./VoicePaidProbeConfirmDialog.js";

export function VoiceInputSettingsCard({
  isDesktop = true,
  shouldFocusOnMount = false,
  onFocusHandled,
  onReturnToComposer,
}: {
  isDesktop?: boolean;
  shouldFocusOnMount?: boolean;
  onFocusHandled?: () => void;
  onReturnToComposer?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  const adapter = useOptionalVoiceInputAdapter();
  const supported = useVoiceInputSupported();
  const hostState = useVoiceInputStore((state) => state.hostState);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const channels = useVoiceInputStore((state) => state.channels);
  const localModels = useVoiceInputStore((state) => state.localModels);
  const hasRecentPassedProbe = useVoiceInputStore((state) => state.hasRecentPassedProbe);
  const actions = useVoiceSettingsActions(adapter);
  const { removeChannel, moveChannel, setChannelEnabled } = actions;

  const [listExpanded, setListExpanded] = useState(true);
  const [channelDialogOpen, setChannelDialogOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<VoiceChannelConfig | null>(null);
  const [modelsDialogOpen, setModelsDialogOpen] = useState(false);
  const [dockerDialogOpen, setDockerDialogOpen] = useState(false);
  const [paidConfirmChannel, setPaidConfirmChannel] = useState<VoiceChannelConfig | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    const focusNow = () => {
      window.requestAnimationFrame(() => {
        focusVoiceInputSettingsCard(cardRef.current);
        onFocusHandled?.();
      });
    };
    if (shouldFocusOnMount || consumePendingSettingsCardTarget() === "voiceInput") {
      focusNow();
    }
    return addSettingsCardTargetListener(() => {
      consumePendingSettingsCardTarget();
      focusNow();
    });
  }, [shouldFocusOnMount, onFocusHandled]);

  const summary = useMemo(
    () => resolveVoicePrioritySummary(channels, localModels),
    [channels, localModels],
  );
  const prioritySummaryText =
    summary.configuredChannels.length > 0
      ? summary.configuredChannels.map((item) => item.name).join(" → ")
      : text("voiceInput.card.priorityEmpty");
  const showReturnButton = Boolean(
    onReturnToComposer && (hasRecentPassedProbe || summary.effectivePrimary !== null),
  );

  if (!supported) return null;
  return (
    <div
      ref={cardRef}
      id="voice-input-settings-card"
      tabIndex={-1}
      className="scroll-mt-4 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
      data-testid="voice-input-settings-card"
    >
      <SettingsGroupCard
        icon={<MicIcon />}
        title={text("voiceInput.card.title")}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <SettingsBadge>{text("voiceInput.card.scopeBadge")}</SettingsBadge>
            {adapter?.isServerLocal ? (
              <SettingsStatusBadge tone="brand">
                {text("voiceInput.card.serverLocalBadge")}
              </SettingsStatusBadge>
            ) : null}
          </div>
        }
        description={text("voiceInput.card.description")}
        action={
          showReturnButton ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onReturnToComposer}
              data-testid="voice-return-to-composer"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>{text("voiceInput.card.returnToComposer")}</span>
            </Button>
          ) : null
        }
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={hostState === "failed" || hostState === "loading"}
                data-testid="voice-add-service-button"
                onClick={() => {
                  setEditingChannel(null);
                  setChannelDialogOpen(true);
                }}
              >
                <PlusIcon className="size-3.5" />
                <span>{text("voiceInput.card.addService")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="voice-manage-models-button"
                onClick={() => setModelsDialogOpen(true)}
              >
                <HardDriveIcon className="size-3.5" />
                <span>{text("voiceInput.card.manageModels")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="voice-docker-compose-button"
                onClick={() => setDockerDialogOpen(true)}
              >
                <TerminalSquareIcon className="size-3.5" />
                <span>{text("voiceInput.card.viewDockerCompose")}</span>
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-ui-xs text-foreground-subtle">
                {text("voiceInput.card.probeSelectedSkipPaidHint")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={channels.length === 0 || actions.batchProbing}
                data-testid="voice-probe-batch-button"
                onClick={() => void actions.runBatchProbe()}
              >
                <RefreshCwIcon
                  className={actions.batchProbing ? "size-3.5 animate-spin" : "size-3.5"}
                />
                <span>{text("voiceInput.card.probeSelected")}</span>
              </Button>
            </div>
          </div>
        }
      >
        <div className="space-y-3 p-4 pb-3">
          <VoiceInputEnableRow />
          {hostState === "failed" ? (
            <SettingsNotice tone="warning" role="status">
              {text("voiceInput.card.loadFailed")}{" "}
              <Button type="button" size="xs" onClick={() => void adapter?.refresh?.()}>
                {text("voiceInput.row.retryProbe")}
              </Button>
            </SettingsNotice>
          ) : !adapter ? (
            <div data-testid="voice-adapter-pending-notice">
              <SettingsNotice tone="neutral" role="status">
                {text("voiceInput.card.adapterPendingNotice")}
              </SettingsNotice>
            </div>
          ) : null}
          {!isDesktop ? (
            <SettingsNotice tone="warning" role="status">
              {text("voiceInput.card.webModeNotice")}
            </SettingsNotice>
          ) : null}
          {actions.inlineNotice ? (
            <SettingsNotice tone="warning" role="status">
              {actions.inlineNotice}
            </SettingsNotice>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/80 bg-surface/40 px-3 py-2.5">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="shrink-0 text-ui-sm font-medium text-foreground">
                  {text("voiceInput.card.prioritySummaryLabel")}
                </span>
                <span
                  className="min-w-0 break-words text-ui-sm text-foreground-subtle"
                  data-testid="voice-priority-summary"
                >
                  {prioritySummaryText}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-ui-xs">
                <span className="text-foreground-subtle">
                  {text("voiceInput.card.effectivePrimaryLabel")}
                </span>
                <SettingsStatusBadge
                  tone={summary.effectivePrimary ? "success" : "neutral"}
                  showDot
                >
                  <span data-testid="voice-effective-primary">
                    {summary.effectivePrimary
                      ? summary.effectivePrimary.name
                      : text("voiceInput.card.effectivePrimaryNone")}
                  </span>
                </SettingsStatusBadge>
              </div>
            </div>

            {channels.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={listExpanded}
                data-testid="voice-priority-toggle"
                onClick={() => setListExpanded((prev) => !prev)}
              >
                {listExpanded ? (
                  <ChevronUpIcon className="size-3.5" />
                ) : (
                  <ChevronDownIcon className="size-3.5" />
                )}
                <span>
                  {text(
                    listExpanded
                      ? "voiceInput.card.collapsePriority"
                      : "voiceInput.card.expandPriority",
                  )}
                </span>
              </Button>
            ) : null}
          </div>
        </div>

        {channels.length === 0 ? (
          <div
            className="mx-4 mb-4 rounded-xl border border-dashed border-border/90 bg-surface/25 px-4 py-6 text-center"
            data-testid="voice-empty-state"
          >
            <p className="text-ui-base font-medium text-foreground">
              {text("voiceInput.card.emptyTitle")}
            </p>
            <p className="mx-auto mt-1 max-w-lg text-ui-sm leading-5 text-foreground-subtle">
              {text("voiceInput.card.emptyDescription")}
            </p>
          </div>
        ) : listExpanded ? (
          <div className="border-t border-border/70">
            <p className="px-4 py-2 text-ui-xs text-foreground-subtle">
              {text("voiceInput.card.priorityHint")}
            </p>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (!over || active.id === over.id) return;
                const from = channels.findIndex((item) => item.id === active.id);
                const to = channels.findIndex((item) => item.id === over.id);
                moveChannel(from, to);
              }}
            >
              <SortableContext
                items={channels.map((item) => item.id)}
                strategy={verticalListSortingStrategy}
              >
                <ol data-testid="voice-priority-list" className="border-t border-border/70">
                  {channels.map((channel, index) => (
                    <VoiceInputChannelRow
                      key={channel.id}
                      channel={channel}
                      index={index}
                      total={channels.length}
                      isEffectivePrimary={summary.effectivePrimary?.id === channel.id}
                      model={localModels.find((entry) => entry.id === channel.local?.modelId)}
                      sortingDisabled={actions.batchProbing}
                      onMove={moveChannel}
                      onProbe={(item) =>
                        isPaidVoiceChannel(item)
                          ? setPaidConfirmChannel(item)
                          : void actions.runProbe(item)
                      }
                      onConfigure={(item) => {
                        setEditingChannel(item);
                        setChannelDialogOpen(true);
                      }}
                      onOpenModels={() => setModelsDialogOpen(true)}
                      onToggleEnabled={(item, checked) => setChannelEnabled(item.id, checked)}
                      onRemove={removeChannel}
                    />
                  ))}
                </ol>
              </SortableContext>
            </DndContext>
          </div>
        ) : null}
      </SettingsGroupCard>

      <VoiceChannelDialog
        open={channelDialogOpen}
        editing={editingChannel}
        onOpenChange={setChannelDialogOpen}
        onSave={actions.saveChannel}
      />
      <VoiceLocalModelsDialog
        open={modelsDialogOpen}
        models={localModels}
        channels={channels}
        adapter={adapter}
        onOpenChange={setModelsDialogOpen}
        onDownload={actions.downloadModel}
        onCancelDownload={actions.cancelModelDownload}
        onDelete={actions.deleteModel}
        onAddAsChannel={actions.addModelAsChannel}
      />
      <VoiceDockerComposeDialog open={dockerDialogOpen} onOpenChange={setDockerDialogOpen} />
      <VoicePaidProbeConfirmDialog
        channel={paidConfirmChannel}
        onCancel={() => setPaidConfirmChannel(null)}
        onConfirm={(channel) => {
          setPaidConfirmChannel(null);
          void actions.runProbe(channel, true);
        }}
      />
    </div>
  );
}
