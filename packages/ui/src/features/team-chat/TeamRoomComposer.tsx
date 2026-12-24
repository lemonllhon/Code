import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { ArrowUp, AtSign, Hand, Plus, RefreshCw } from "lucide-react";
import type {
  TeamMember,
  TeamMessageAttachment,
  TeamPermissionMode,
  TeamRoom,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamComposerAttachmentStrip } from "./TeamComposerAttachmentStrip.js";
import { TeamPermissionModeSelect } from "./TeamPermissionModeSelect.js";
import { nextClientTempId } from "./teamChatModels.js";
import { checkpointTitles, type TeamCheckpointView } from "./teamCheckpointView.js";

export interface TeamRoomComposerProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  checkpoint: TeamCheckpointView;
  onSend: (text: string, attachments: readonly TeamMessageAttachment[]) => Promise<void>;
  onQuickContinue: () => Promise<void>;
  onChangePermissionMode?: (mode: TeamPermissionMode) => Promise<void>;
}

const MAX_INLINE_PREVIEW_BYTES = 256 * 1024;

function readPreviewDataUrl(file: File): Promise<string | undefined> {
  if (!file.type.startsWith("image/") || file.size > MAX_INLINE_PREVIEW_BYTES) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
    reader.onerror = () => resolve(undefined);
    reader.readAsDataURL(file);
  });
}

export function TeamRoomComposer({
  room,
  members,
  checkpoint,
  onSend,
  onQuickContinue,
  onChangePermissionMode,
}: TeamRoomComposerProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const resolution = useWorkspaceServicesResolution(
    room.project?.workspacePath,
    room.project?.remoteSessionId,
    room.project?.workspaceIdentity,
  );
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<TeamMessageAttachment[]>([]);
  const [staging, setStaging] = useState(false);
  const [sending, setSending] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const adminMember = members.find((m) => m.isAdmin) ?? members[0];
  const submitDisabled = (!text.trim() && attachments.length === 0) || sending || staging;

  const addFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 8);
    if (files.length === 0) return;
    setStaging(true);
    try {
      const stagedList: TeamMessageAttachment[] = [];
      const transfer = resolution.services.promptAttachmentTransferService;
      for (const file of files) {
        const isImage = file.type.startsWith("image/");
        const previewDataUrl = await readPreviewDataUrl(file);
        const nativePath = (file as File & { path?: string }).path;
        let resolvedPath = nativePath;
        let resolvedMime = file.type || (isImage ? "image/png" : "application/octet-stream");
        let resolvedBytes = file.size;

        if (nativePath && transfer?.stage && room.project) {
          let staged: Awaited<ReturnType<typeof transfer.stage>> | null = null;
          try {
            staged = await transfer.stage({
              operationId: nextClientTempId("tatt"),
              workspacePath: room.project.workspacePath,
              ...(room.project.workspaceIdentity
                ? { workspaceIdentity: room.project.workspaceIdentity }
                : {}),
              ...(room.project.remoteSessionId
                ? { remoteSessionId: room.project.remoteSessionId }
                : {}),
              localPath: nativePath,
              fileName: file.name,
              mime: resolvedMime,
              sizeBytes: file.size,
            });
          } catch (stageFallback) {
            // 暂存不可用时保留本地路径或预览元数据，避免打断群聊发图。
            logger.debug("[team-chat] attachment stage fallback", stageFallback);
          }
          if (staged) {
            resolvedPath = staged.ref;
            resolvedBytes = staged.bytes;
            if (staged.mime) resolvedMime = staged.mime;
          }
        }

        stagedList.push({
          id: nextClientTempId("att"),
          name: file.name || "attachment",
          ...(resolvedPath ? { path: resolvedPath } : {}),
          mimeType: resolvedMime,
          isImage,
          bytes: resolvedBytes,
          ...(previewDataUrl ? { previewDataUrl } : {}),
        });
      }
      setAttachments((prev) => [...prev, ...stagedList].slice(0, 12));
    } finally {
      setStaging(false);
    }
  };

  const insertMention = (handle: string) => {
    setText((prev) => {
      const cleaned = prev.endsWith("@") ? prev.slice(0, -1) : prev;
      const prefix = cleaned && !cleaned.endsWith(" ") ? `${cleaned} ` : cleaned;
      return `${prefix}@${handle} `;
    });
    setMentionOpen(false);
    textareaRef.current?.focus();
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes("Files")) {
      e.preventDefault();
      if (!dragActive) setDragActive(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragActive(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  };

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || sending || staging) return;
    const outboundText = trimmed || `[附件 ${attachments.map((a) => a.name).join(", ")}]`;
    const outboundAttachments = [...attachments];
    setSending(true);
    try {
      setText("");
      setAttachments([]);
      setMentionOpen(false);
      await onSend(outboundText, outboundAttachments);
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      data-testid="team-room-composer"
      className="relative mx-auto w-full max-w-4xl px-3 pb-3 pt-1.5 md:px-5"
    >
      <input
        ref={fileInputRef}
        data-testid="team-room-file-input"
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) void addFiles(e.target.files);
          e.target.value = "";
        }}
      />

      {/* 观察仅保留时间线中的进度入口，避免输入区再次提示用户重新派发。 */}
      {checkpoint && !checkpoint.observationTarget ? (
        <div
          data-testid="team-composer-checkpoint-banner"
          className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/50 bg-warning/10 px-3 py-1.5"
        >
          <span className="min-w-0 flex-1 text-ui-xs text-foreground">
            {t(checkpointTitles[checkpoint.reason])}
          </span>
          <Button
            size="sm"
            variant="default"
            data-testid="team-composer-quick-continue"
            disabled={checkpoint.busy}
            onClick={() => void onQuickContinue()}
            className="h-7 shrink-0 gap-1 text-ui-xs"
          >
            <RefreshCw className="size-3" />
            {t(
              checkpoint.reason === "stagnant"
                ? "teamChat.room.quickContinueBtn"
                : "teamChat.room.checkpointRetry",
            )}
          </Button>
        </div>
      ) : null}

      {mentionOpen ? (
        <div
          data-testid="team-mention-popover"
          className="mb-2 flex flex-wrap gap-1.5 rounded-xl border border-border bg-popover p-2 shadow-md"
        >
          <button
            type="button"
            data-testid="team-mention-all"
            onClick={() => insertMention(t("teamChat.room.mentionAll"))}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-ui-xs font-medium text-foreground hover:bg-surface-hover"
          >
            @{t("teamChat.room.mentionAll")}
          </button>
          {members.map((member) => (
            <button
              key={member.memberId}
              type="button"
              data-testid={`team-mention-member-${member.roleName}`}
              onClick={() => insertMention(member.displayName)}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-subtle px-2.5 py-1 text-ui-xs text-foreground hover:bg-surface-hover"
            >
              <TeamMemberAvatar
                avatar={member.avatar}
                color={member.color}
                roleName={member.roleName}
                size="xs"
              />
              <span>@{member.displayName}</span>
            </button>
          ))}
        </div>
      ) : null}

      {/* 复用主会话 ChatPromptEditor 同款 chat-prompt-shell 视觉壳子，自然融入壁纸与明暗主题。 */}
      <div
        data-composer-presentation="default"
        data-composer-drop-active={dragActive ? "true" : undefined}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "chat-prompt-shell relative flex flex-col gap-2.5 overflow-hidden rounded-2xl border p-3 transition-colors",
          "border-input-border bg-input hover:border-input-border-hover focus-within:!border-input-border-focused focus-within:bg-input-focused",
          dragActive && "border-brand bg-input-focused ring-1 ring-brand/30",
        )}
      >
        {dragActive ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-accent/55 backdrop-blur-sm">
            <div className="flex items-center gap-2 rounded-full border border-border bg-accent px-4 py-2 text-ui-base text-foreground shadow-sm">
              <Hand className="size-4 text-foreground" />
              <span>{t("teamChat.room.composerDropHint")}</span>
            </div>
          </div>
        ) : null}

        <TeamComposerAttachmentStrip
          attachments={attachments}
          onRemove={(id) => setAttachments((prev) => prev.filter((item) => item.id !== id))}
        />

        <textarea
          ref={textareaRef}
          data-testid="team-room-input"
          value={text}
          onPaste={handlePaste}
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            if (val.endsWith("@")) setMentionOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          rows={2}
          placeholder={t("teamChat.room.composerPlaceholder")}
          className="max-h-40 min-h-[40px] w-full resize-none bg-transparent text-ui-base leading-relaxed text-foreground placeholder:text-foreground-subtlest focus:outline-none"
        />

        <div className="flex items-center gap-2" data-composer-toolbar>
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <ControlHintTooltip title={t("teamChat.room.attachBtn")}>
              <Button
                type="button"
                variant="ghost"
                size="icon-md"
                data-testid="team-attach-trigger"
                aria-label={t("teamChat.room.attachBtn")}
                disabled={staging}
                onClick={() => fileInputRef.current?.click()}
                className="shrink-0 text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
              >
                <Plus className="size-4" />
              </Button>
            </ControlHintTooltip>

            {onChangePermissionMode ? (
              <TeamPermissionModeSelect
                value={room.permissionMode ?? "build"}
                onChange={(mode) => void onChangePermissionMode(mode)}
              />
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="team-mention-trigger"
              aria-label="@"
              onClick={() => setMentionOpen((v) => !v)}
              className="h-8 shrink-0 gap-1 rounded-lg px-2 text-ui-xs text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
            >
              <AtSign className="size-3.5" />
              <span>{t("teamChat.room.composerMentionTrigger")}</span>
            </Button>

            {adminMember?.modelSelection ? (
              <span className="hidden min-w-0 truncate pl-1 text-ui-xs text-foreground-subtlest md:inline">
                {adminMember.displayName} · {adminMember.modelSelection.modelId}
                {adminMember.modelSelection.options?.reasoningLevel
                  ? ` · ${adminMember.modelSelection.options.reasoningLevel}`
                  : ""}
              </span>
            ) : null}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <ControlHintTooltip title={t("teamChat.room.composerSend")} shortcut="Enter">
              <Button
                type="button"
                size="icon-md"
                data-testid="team-room-send-btn"
                aria-label={t("teamChat.room.composerSend")}
                disabled={submitDisabled}
                onClick={() => void handleSubmit()}
                className="composer-submit-primary gap-1 rounded-lg bg-brand text-ui-base text-foreground-inverse hover:bg-brand/80"
              >
                {sending || staging ? (
                  <Spinner className="size-4" />
                ) : (
                  <ArrowUp className="size-4" />
                )}
                <span className="sr-only">{t("teamChat.room.composerSend")}</span>
              </Button>
            </ControlHintTooltip>
          </div>
        </div>
      </div>
    </div>
  );
}
