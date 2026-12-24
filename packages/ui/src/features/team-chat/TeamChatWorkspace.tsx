import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, PanelRightOpen, X } from "lucide-react";
import type { IModelSelectionService, ITeamChatService } from "@lcode/services";
import type {
  CreateTeamRoomInput,
  ModelSelection,
  ParseQuickTeamProjectCandidate,
  TeamRoomControlInput,
  TeamRoomMutation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { TeamChatAvatarMosaic } from "./TeamChatAvatarMosaic.js";
import { TeamChatHub, toQuickModelCandidates } from "./TeamChatHub.js";
import { TeamGoalIsland } from "./TeamGoalIsland.js";
import { TeamRoomBuilder } from "./TeamRoomBuilder.js";
import { TeamRoomComposer } from "./TeamRoomComposer.js";
import { TeamRoomRightPanel } from "./TeamRoomRightPanel.js";
import { TeamRoomTimeline } from "./TeamRoomTimeline.js";
import { teamCheckpointView } from "./teamCheckpointView.js";
import {
  ensureCompleteModelSelection,
  flattenModelSelectionView,
  nextClientTempId,
} from "./teamChatModels.js";
import { useTeamChatCatalogs } from "./useTeamChatCatalogs.js";
import { useTeamChatUiIntentStore } from "./teamChatUiIntentStore.js";
import { useTeamChatRoomState } from "./useTeamChat.js";
import { useTeamRoomDeletion } from "./useTeamRoomDeletion.js";

export interface TeamChatWorkspaceProps {
  projects: readonly ParseQuickTeamProjectCandidate[];
  initialRoomId?: string | null;
  initialBuilderProjectKey?: string | null;
  onBuilderRequestConsumed?: () => void;
  onActiveRoomIdChange?: (roomId: string | null) => void;
  teamChatServiceOverride?: ITeamChatService | null;
  modelSelectionServiceOverride?: IModelSelectionService | null;
  defaultModelSelection?: ModelSelection;
}

export function TeamChatWorkspace({
  projects,
  initialRoomId = null,
  initialBuilderProjectKey = null,
  onBuilderRequestConsumed,
  onActiveRoomIdChange,
  teamChatServiceOverride,
  modelSelectionServiceOverride,
  defaultModelSelection,
}: TeamChatWorkspaceProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const baseServices = useBaseWorkspaceServices();
  const modelRead = useModelSelectionServiceView(
    modelSelectionServiceOverride ?? baseServices.modelSelectionService,
  );
  const modelOptions = useMemo(
    () =>
      modelRead.state.status === "ready" ? flattenModelSelectionView(modelRead.state.view) : [],
    [modelRead.state],
  );
  const effectiveDefaultModel = useMemo(
    () =>
      ensureCompleteModelSelection(
        defaultModelSelection ??
          (modelRead.state.status === "ready"
            ? (modelRead.state.view.preferredSelection ??
              modelRead.state.view.effectiveSelection ??
              undefined)
            : undefined),
        modelOptions,
      ),
    [defaultModelSelection, modelOptions, modelRead.state],
  );

  const pendingBuilderProjectKey = useTeamChatUiIntentStore((s) => s.pendingBuilderProjectKey);
  const consumeBuilderProjectKey = useTeamChatUiIntentStore((s) => s.consumeBuilderProjectKey);
  const resolvedBuilderSeed = initialBuilderProjectKey ?? pendingBuilderProjectKey;

  const [viewMode, setViewMode] = useState<"hub" | "builder" | "room">(
    resolvedBuilderSeed ? "builder" : initialRoomId ? "room" : "hub",
  );
  const [activeRoomId, setActiveRoomId] = useState<string | null>(initialRoomId);
  const [builderSeedProjectKey, setBuilderSeedProjectKey] = useState<string | undefined>(
    resolvedBuilderSeed ?? undefined,
  );
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [resumingRoomId, setResumingRoomId] = useState<string | null>(null);

  useEffect(() => {
    if (resolvedBuilderSeed) {
      setBuilderSeedProjectKey(resolvedBuilderSeed);
      setViewMode("builder");
      setActiveRoomId(null);
      onBuilderRequestConsumed?.();
      consumeBuilderProjectKey();
    }
  }, [consumeBuilderProjectKey, onBuilderRequestConsumed, resolvedBuilderSeed]);

  useEffect(() => {
    if (initialRoomId && initialRoomId !== activeRoomId) {
      setActiveRoomId(initialRoomId);
      setViewMode("room");
    }
  }, [activeRoomId, initialRoomId]);

  const roomState = useTeamChatRoomState(
    viewMode === "room" ? activeRoomId : null,
    teamChatServiceOverride,
  );
  const activeCatalogProject =
    roomState.snapshot?.room.project ??
    projects.find((p) => p.workspaceKey === builderSeedProjectKey) ??
    projects[0];
  const catalogs = useTeamChatCatalogs(
    activeCatalogProject?.workspacePath,
    activeCatalogProject?.workspaceIdentity,
  );

  const openRoom = (roomId: string) => {
    setActiveRoomId(roomId);
    setViewMode("room");
    setMobilePanelOpen(false);
    onActiveRoomIdChange?.(roomId);
  };

  const backToHub = () => {
    setViewMode("hub");
    setActiveRoomId(null);
    setMobilePanelOpen(false);
    onActiveRoomIdChange?.(null);
  };

  const handleCreateRoom = async (input: CreateTeamRoomInput) => {
    const normalized: CreateTeamRoomInput = {
      ...input,
      members: input.members.map((m) => {
        const modelSelection = ensureCompleteModelSelection(
          m.modelSelection ?? effectiveDefaultModel,
          modelOptions,
        );
        const fallbackSelection = ensureCompleteModelSelection(m.fallbackSelection, modelOptions);
        return {
          ...m,
          ...(modelSelection ? { modelSelection } : {}),
          ...(fallbackSelection ? { fallbackSelection } : {}),
        };
      }),
    };
    const created = await roomState.createRoom(normalized);
    if (created) openRoom(created.room.roomId);
  };

  const { requestDelete, dialog } = useTeamRoomDeletion(roomState.service, (roomId) => {
    if (activeRoomId === roomId) backToHub();
  });

  if (!roomState.service) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-ui-caption text-foreground-muted">
        {t("teamChat.room.serviceUnavailable")}
      </div>
    );
  }

  if (viewMode === "builder") {
    return (
      <div className="h-full min-h-0 overflow-y-auto bg-transparent">
        <TeamRoomBuilder
          projects={projects}
          extraRoles={catalogs.extraRoles}
          availableSkills={catalogs.availableSkills}
          modelOptions={modelOptions}
          defaultModelSelection={effectiveDefaultModel}
          initialProjectKey={builderSeedProjectKey}
          onCancel={backToHub}
          onCreate={handleCreateRoom}
        />
      </div>
    );
  }

  if (viewMode === "room" && roomState.snapshot) {
    const { room, members, messages, calls, goal, tasks, approvals, memories, liveTurns } =
      roomState.snapshot;
    const checkpoint = room.deletionPending
      ? null
      : teamCheckpointView(room, members, calls, approvals, resumingRoomId === room.roomId);
    const handleMutation = async (mutation: TeamRoomMutation) => {
      if (!room.deletionPending) await roomState.mutateRoom(mutation);
    };
    // 输入区和时间线共用提交状态，避免同一断点从另一处重复恢复。
    const handleControl = async (control: TeamRoomControlInput) => {
      if (room.deletionPending) return;
      if (control.action !== "resumeCheckpoint") {
        await roomState.controlRoom(control);
        return;
      }
      if (!checkpoint || checkpoint.busy) return;
      setResumingRoomId(room.roomId);
      try {
        await roomState.controlRoom({
          ...control,
          memberId:
            checkpoint.observationTarget?.memberId ??
            control.memberId ??
            checkpoint.blockedMembers[0]?.memberId,
        });
      } catch {
        toast(
          t(
            checkpoint.observationTarget
              ? "teamChat.room.checkpointCheckFailed"
              : "teamChat.room.checkpointRetryFailed",
          ),
          { variant: "warning" },
        );
      } finally {
        setResumingRoomId((id) => (id === room.roomId ? null : id));
      }
    };
    const panel = room.deletionPending ? null : (
      <TeamRoomRightPanel
        room={room}
        members={members}
        tasks={tasks}
        memories={memories}
        projects={projects}
        modelOptions={modelOptions}
        extraRoles={catalogs.extraRoles}
        availableSkills={catalogs.availableSkills}
        onMutate={handleMutation}
        onControl={handleControl}
      />
    );
    return (
      <div
        data-testid="team-chat-room"
        className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent"
      >
        {dialog}
        <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 md:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              data-testid="team-room-back-btn"
              aria-label={t("teamChat.room.back")}
              onClick={backToHub}
              className="h-8 gap-1 px-2 text-ui-xs"
            >
              <ArrowLeft className="size-4" />
              <span className="hidden sm:inline">{t("teamChat.room.back")}</span>
            </Button>
            <TeamChatAvatarMosaic members={members} size="sm" />
            <div className="min-w-0">
              <h1 className="truncate text-ui-base font-semibold text-foreground">{room.name}</h1>
              <div className="text-ui-xs text-foreground-muted">
                {t("teamChat.room.membersCount", { count: members.length })}
              </div>
            </div>
          </div>

          {panel ? (
            <Button
              variant="outline"
              size="sm"
              data-testid="team-mobile-panel-toggle"
              onClick={() => setMobilePanelOpen((v) => !v)}
              className="h-8 gap-1 px-2.5 text-ui-xs lg:hidden"
            >
              <PanelRightOpen className="size-4" />
              <span>{t("teamChat.room.openDrawer")}</span>
            </Button>
          ) : null}
        </header>

        {!room.deletionPending ? (
          <TeamGoalIsland
            room={room}
            goal={goal}
            onMutate={handleMutation}
            onControl={handleControl}
          />
        ) : null}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <TeamRoomTimeline
              room={room}
              members={members}
              messages={messages}
              checkpoint={checkpoint}
              approvals={room.deletionPending ? [] : approvals}
              liveTurns={room.deletionPending ? [] : liveTurns}
              modelOptions={modelOptions}
              onControl={handleControl}
            />
            {room.deletionPending ? (
              <div
                data-testid="team-room-deletion-pending"
                className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-3"
              >
                <p role="status" className="text-ui-caption text-foreground-subtle">
                  {t("teamChat.delete.readOnly")}
                </p>
                <Button variant="outline" onClick={() => requestDelete(room.roomId)}>
                  {t("teamChat.delete.resume")}
                </Button>
              </div>
            ) : (
              <TeamRoomComposer
                room={room}
                members={members}
                checkpoint={checkpoint}
                onChangePermissionMode={(permissionMode) =>
                  handleMutation({ kind: "setPermissionMode", roomId: room.roomId, permissionMode })
                }
                onSend={async (text, attachments) => {
                  await roomState.sendMessage({
                    roomId: room.roomId,
                    text,
                    ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
                    clientMessageId: nextClientTempId("tmsg"),
                  });
                }}
                onQuickContinue={() =>
                  handleControl({ action: "resumeCheckpoint", roomId: room.roomId })
                }
              />
            )}
          </div>

          {panel ? (
            <div className="hidden w-80 shrink-0 border-l border-border lg:block">{panel}</div>
          ) : null}
        </div>

        {mobilePanelOpen && panel ? (
          <div
            data-testid="team-mobile-panel-drawer"
            className="fixed inset-0 z-50 flex justify-end bg-black/40 lg:hidden"
          >
            <div className="flex h-full w-[88vw] max-w-sm flex-col bg-background shadow-xl">
              <div className="flex items-center justify-between border-b border-border px-3 py-2">
                <span className="text-ui-sm font-semibold text-foreground">
                  {t("teamChat.room.openDrawer")}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  data-testid="team-mobile-panel-close"
                  onClick={() => setMobilePanelOpen(false)}
                  className="h-8 w-8 p-0"
                >
                  <X className="size-4" />
                </Button>
              </div>
              <div className="min-h-0 flex-1">{panel}</div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-transparent">
      {dialog}
      <TeamChatHub
        service={roomState.service}
        projects={projects}
        modelOptions={modelOptions}
        defaultModelSelection={effectiveDefaultModel}
        onParseQuickTeam={(prompt) =>
          roomState.parseQuickTeam({
            prompt,
            projects: [...projects],
            roles: [...catalogs.quickRoleCandidates],
            models: toQuickModelCandidates(modelOptions),
            ...(effectiveDefaultModel ? { defaultModelSelection: effectiveDefaultModel } : {}),
          })
        }
        onCreateRoom={handleCreateRoom}
        onOpenRoom={openRoom}
        onDeleteRoom={requestDelete}
        onOpenBuilder={(seed) => {
          setBuilderSeedProjectKey(seed);
          setViewMode("builder");
        }}
      />
    </div>
  );
}
