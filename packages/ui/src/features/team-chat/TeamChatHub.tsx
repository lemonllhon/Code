import { useMemo, useState } from "react";
import { Plus, Sparkles, Users } from "lucide-react";
import type { ITeamChatService } from "@lcode/services";
import type {
  CreateTeamRoomInput,
  CreateTeamRoomMemberInput,
  ModelSelection,
  ParseQuickTeamProjectCandidate,
  QuickTeamDraft,
  TeamWorkspaceIsolation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamHubRoomCard } from "./TeamHubRoomCard.js";
import { TeamQuickDraftCard } from "./TeamQuickDraftCard.js";
import { useTeamChatSummaryList, useTeamRoomArchive } from "./useTeamChat.js";
import {
  BUILTIN_TEAM_ROLE_TEMPLATES,
  buildProjectBindingFromCandidate,
  decodeModelSelectionKey,
  memberInputFromTemplate,
  toQuickModelCandidates,
  type TeamModelOption,
} from "./teamChatModels.js";

export interface TeamChatHubProps {
  service: ITeamChatService;
  projects: readonly ParseQuickTeamProjectCandidate[];
  modelOptions: readonly TeamModelOption[];
  defaultModelSelection?: ModelSelection;
  onParseQuickTeam: (prompt: string) => Promise<QuickTeamDraft | null>;
  onCreateRoom: (input: CreateTeamRoomInput) => Promise<void>;
  onOpenRoom: (roomId: string) => void;
  onDeleteRoom: (roomId: string) => void;
  onOpenBuilder: (seedProjectKey?: string) => void;
}

export function TeamChatHub({
  service,
  projects,
  modelOptions,
  defaultModelSelection,
  onParseQuickTeam,
  onCreateRoom,
  onOpenRoom,
  onDeleteRoom,
  onOpenBuilder,
}: TeamChatHubProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [quickPrompt, setQuickPrompt] = useState("");
  const [parsing, setParsing] = useState(false);
  const [draft, setDraft] = useState<QuickTeamDraft | null>(null);
  const [draftMembers, setDraftMembers] = useState<CreateTeamRoomMemberInput[]>([]);
  const [draftProjectKey, setDraftProjectKey] = useState<string>("");
  const [draftIsolation, setDraftIsolation] = useState<TeamWorkspaceIsolation>("shared");
  const [draftRoomName, setDraftRoomName] = useState("");
  const [creating, setCreating] = useState(false);
  const [filterKey, setFilterKey] = useState<string>("all");
  const archived = filterKey === "archived";
  const { rooms, loading, failed, refresh } = useTeamChatSummaryList(service, { archived });
  const setArchived = useTeamRoomArchive(service);

  const filteredRooms = useMemo(() => {
    if (filterKey === "all" || filterKey === "archived") return rooms;
    if (filterKey === "free") return rooms.filter((item) => !item.room.project);
    return rooms.filter((item) => item.room.project?.workspaceKey === filterKey);
  }, [filterKey, rooms]);

  const handleQuickParse = async () => {
    const trimmed = quickPrompt.trim();
    if (!trimmed || parsing) return;
    setParsing(true);
    try {
      const parsed = await onParseQuickTeam(trimmed);
      if (!parsed) return;
      setDraft(parsed);
      setDraftRoomName(parsed.roomName);
      setDraftProjectKey(parsed.project?.workspaceKey ?? "");
      setDraftIsolation(parsed.isolation);
      setDraftMembers(parsed.members);
    } finally {
      setParsing(false);
    }
  };

  const handleConfirmDraft = async () => {
    if (!draft || creating || draftMembers.length === 0) return;
    setCreating(true);
    try {
      const candidate = projects.find((p) => p.workspaceKey === draftProjectKey);
      const project = buildProjectBindingFromCandidate(candidate, draftIsolation);
      await onCreateRoom({
        name: draftRoomName.trim() || draft.roomName,
        project,
        members: draftMembers,
        initialPrompt: draft.initialPrompt,
      });
      setDraft(null);
      setQuickPrompt("");
    } finally {
      setCreating(false);
    }
  };

  const handleLaunchPreset = async (preset: "fullstack" | "debug" | "content") => {
    if (creating) return;
    setCreating(true);
    try {
      const activeProject = projects[0];
      const byRole = (role: string) =>
        BUILTIN_TEAM_ROLE_TEMPLATES.find((r) => r.roleName === role) ??
        BUILTIN_TEAM_ROLE_TEMPLATES[0]!;
      const roleNames =
        preset === "fullstack"
          ? ["chief", "backend", "frontend", "reviewer"]
          : preset === "debug"
            ? ["chief", "architect", "backend", "tester"]
            : ["chief", "writer", "frontend"];
      const name =
        preset === "fullstack"
          ? t("teamChat.hub.presetFullstackTitle")
          : preset === "debug"
            ? t("teamChat.hub.presetDebugTitle")
            : t("teamChat.hub.presetContentTitle");
      // 预设小队默认共享当前工作区以实现秒级首响；需隔离分支时可在建群页或指令中显式选择 Worktree。
      const project =
        preset === "content" ? null : buildProjectBindingFromCandidate(activeProject, "shared");
      await onCreateRoom({
        name,
        project,
        members: roleNames.map((role) =>
          memberInputFromTemplate(byRole(role), defaultModelSelection),
        ),
      });
    } finally {
      setCreating(false);
    }
  };

  const updateDraftMemberModel = (index: number, encoded: string) => {
    setDraftMembers((prev) =>
      prev.map((m, idx) =>
        idx === index
          ? { ...m, modelSelection: decodeModelSelectionKey(encoded, undefined, modelOptions) }
          : m,
      ),
    );
  };

  return (
    <div
      data-testid="team-chat-hub"
      className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-5 md:px-6 md:py-6"
    >
      <section className="rounded-xl border border-border bg-surface-subtle/60 p-4 md:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Users className="size-5 text-foreground" />
              <h1 className="text-ui-lg font-semibold text-foreground">
                {t("teamChat.hub.title")}
              </h1>
            </div>
            <p className="mt-1 text-ui-caption text-foreground-muted">
              {t("teamChat.hub.subtitle")}
            </p>
          </div>
          <Button
            variant="default"
            size="sm"
            data-testid="team-chat-open-builder"
            onClick={() =>
              onOpenBuilder(projects.find((p) => p.workspaceKey === filterKey)?.workspaceKey)
            }
            className="shrink-0 gap-1.5"
          >
            <Plus className="size-4" />
            {t("teamChat.hub.customBuilderBtn")}
          </Button>
        </div>

        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Input
            data-testid="team-chat-quick-input"
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleQuickParse();
              }
            }}
            placeholder={t("teamChat.hub.quickPlaceholder")}
            className="min-w-0 flex-1 text-ui-base"
          />
          <Button
            data-testid="team-chat-quick-submit"
            disabled={!quickPrompt.trim() || parsing}
            onClick={() => void handleQuickParse()}
            className="shrink-0 gap-1.5"
          >
            <Sparkles className="size-4" />
            {parsing ? t("teamChat.hub.quickParsing") : t("teamChat.hub.quickSubmit")}
          </Button>
        </div>

        {draft ? (
          <TeamQuickDraftCard
            draft={draft}
            draftRoomName={draftRoomName}
            draftProjectKey={draftProjectKey}
            draftIsolation={draftIsolation}
            draftMembers={draftMembers}
            projects={projects}
            modelOptions={modelOptions}
            creating={creating}
            onRoomNameChange={setDraftRoomName}
            onProjectKeyChange={setDraftProjectKey}
            onIsolationChange={setDraftIsolation}
            onMemberModelChange={updateDraftMemberModel}
            onCancel={() => setDraft(null)}
            onConfirm={() => void handleConfirmDraft()}
          />
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui-base font-semibold text-foreground">
            {t(archived ? "teamChat.hub.archivedRooms" : "teamChat.hub.activeRooms")} (
            {filteredRooms.length})
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={filterKey === "all" ? "secondary" : "ghost"}
              aria-pressed={filterKey === "all"}
              onClick={() => setFilterKey("all")}
              className="h-7 px-2.5 text-ui-xs"
            >
              {t("teamChat.hub.filterAll")}
            </Button>
            <Button
              size="sm"
              variant={filterKey === "free" ? "secondary" : "ghost"}
              aria-pressed={filterKey === "free"}
              onClick={() => setFilterKey("free")}
              className="h-7 px-2.5 text-ui-xs"
            >
              {t("teamChat.hub.filterFree")}
            </Button>
            {projects.slice(0, 5).map((p) => (
              <Button
                key={p.workspaceKey}
                size="sm"
                variant={filterKey === p.workspaceKey ? "secondary" : "ghost"}
                aria-pressed={filterKey === p.workspaceKey}
                onClick={() => setFilterKey(p.workspaceKey)}
                className="h-7 max-w-[140px] truncate px-2.5 text-ui-xs"
              >
                {p.label}
              </Button>
            ))}
            <Button
              size="sm"
              variant={archived ? "secondary" : "ghost"}
              aria-pressed={archived}
              onClick={() => setFilterKey("archived")}
              className="h-7 px-2.5 text-ui-xs"
            >
              {t("teamChat.hub.filterArchived")}
            </Button>
          </div>
        </div>

        {loading ? (
          <div role="status" className="text-ui-caption text-foreground-muted">
            {t("common.loading")}
          </div>
        ) : failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-ui-caption">
            {t("teamChat.hub.listFailed")}
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : filteredRooms.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-6 text-center text-ui-caption text-foreground-muted">
            {t(archived ? "teamChat.hub.emptyArchive" : "teamChat.hub.emptyRooms")}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredRooms.map((item) => (
              <TeamHubRoomCard
                key={item.room.roomId}
                summary={item}
                onOpenRoom={onOpenRoom}
                onArchiveRoom={setArchived}
                onDeleteRoom={onDeleteRoom}
              />
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <h2 className="text-ui-sm font-semibold text-foreground-muted">
          {t("teamChat.hub.presetsTitle")}
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {(
            [
              {
                id: "fullstack",
                title: t("teamChat.hub.presetFullstackTitle"),
                desc: t("teamChat.hub.presetFullstackDesc"),
              },
              {
                id: "debug",
                title: t("teamChat.hub.presetDebugTitle"),
                desc: t("teamChat.hub.presetDebugDesc"),
              },
              {
                id: "content",
                title: t("teamChat.hub.presetContentTitle"),
                desc: t("teamChat.hub.presetContentDesc"),
              },
            ] as const
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={creating}
              data-testid={`team-preset-${preset.id}`}
              onClick={() => void handleLaunchPreset(preset.id)}
              className="flex flex-col items-start gap-1.5 rounded-xl border border-border bg-surface-subtle/40 p-3.5 text-left transition-colors hover:bg-surface-hover"
            >
              <span className="text-ui-sm font-semibold text-foreground">{preset.title}</span>
              <span className="text-ui-xs text-foreground-muted">{preset.desc}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

export { toQuickModelCandidates };
