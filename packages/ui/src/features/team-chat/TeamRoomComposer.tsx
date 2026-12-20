import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { AtSign, FileText, Paperclip, RefreshCw, Send, X } from "lucide-react";
import type { TeamMember, TeamMessageAttachment, TeamRoom } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { ComposerImageHoverPreview } from "@/features/composer/core/ComposerImageHoverPreview.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { isCoarseTouchDevice } from "@/shared/lib/pickerFocus.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { nextClientTempId } from "./teamChatModels.js";

export interface TeamRoomComposerProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  onSend: (text: string, attachments: readonly TeamMessageAttachment[]) => Promise<void>;
  onQuickContinue: () => Promise<void>;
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
  onSend,
  onQuickContinue,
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isPaused = room.status === "paused_rate_limit" || room.status === "paused_stagnant";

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

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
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
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
      className="relative border-t border-border bg-background px-3 py-2.5 md:px-5"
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

      {isPaused ? (
        <div
          data-testid="team-composer-checkpoint-banner"
          className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-1.5"
        >
          <span className="min-w-0 flex-1 text-ui-xs text-foreground">
            {t("teamChat.room.checkpointBanner")}
          </span>
          <Button
            size="sm"
            variant="default"
            data-testid="team-composer-quick-continue"
            onClick={() => void onQuickContinue()}
            className="h-7 shrink-0 gap-1 text-ui-xs"
          >
            <RefreshCw className="size-3" />
            {t("teamChat.room.quickContinueBtn")}
          </Button>
        </div>
      ) : null}

      {attachments.length > 0 ? (
        <div
          data-testid="team-composer-attachments"
          className="mb-2 flex flex-wrap items-center gap-2"
        >
          {attachments.map((att) =>
            att.isImage && att.previewDataUrl ? (
              <div
                key={att.id}
                data-testid={`team-attachment-item-${att.id}`}
                className="relative size-14 shrink-0 overflow-visible rounded-lg border border-border bg-surface-subtle"
              >
                {!isCoarseTouchDevice() ? (
                  <HoverCard openDelay={160} closeDelay={80}>
                    <HoverCardTrigger asChild>
                      <img
                        src={att.previewDataUrl}
                        alt={att.name}
                        className="size-full rounded-lg object-cover"
                      />
                    </HoverCardTrigger>
                    <HoverCardContent side="top" className="w-auto p-2">
                      <ComposerImageHoverPreview src={att.previewDataUrl} filename={att.name} />
                    </HoverCardContent>
                  </HoverCard>
                ) : (
                  <img
                    src={att.previewDataUrl}
                    alt={att.name}
                    className="size-full rounded-lg object-cover"
                  />
                )}
                <button
                  type="button"
                  aria-label={t("teamChat.room.removeAttachment")}
                  onClick={() =>
                    setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                  }
                  className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-background text-foreground shadow-sm hover:bg-destructive hover:text-white"
                >
                  <X className="size-3" />
                </button>
              </div>
            ) : (
              <span
                key={att.id}
                data-testid={`team-attachment-item-${att.id}`}
                className="inline-flex max-w-[200px] items-center gap-1.5 rounded-lg border border-border bg-surface-subtle px-2.5 py-1 text-ui-xs text-foreground"
              >
                <FileText className="size-3.5 shrink-0 text-foreground-muted" />
                <span className="truncate">{att.name}</span>
                <button
                  type="button"
                  aria-label={t("teamChat.room.removeAttachment")}
                  onClick={() =>
                    setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                  }
                  className="text-foreground-subtlest hover:text-destructive"
                >
                  <X className="size-3" />
                </button>
              </span>
            ),
          )}
        </div>
      ) : null}

      {mentionOpen ? (
        <div
          data-testid="team-mention-popover"
          className="mb-2 flex flex-wrap gap-1.5 rounded-lg border border-border bg-background p-2 shadow-md"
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
              <TeamMemberAvatar avatar={member.avatar} color={member.color} size="xs" />
              <span>@{member.displayName}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex items-end gap-1.5 rounded-xl border border-border bg-surface-subtle/50 px-2 py-2 focus-within:border-primary/60">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="team-attach-trigger"
          aria-label={t("teamChat.room.attachBtn")}
          disabled={staging}
          onClick={() => fileInputRef.current?.click()}
          className="h-8 w-8 shrink-0 p-0 text-foreground-muted hover:text-foreground"
        >
          <Paperclip className="size-4" />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="team-mention-trigger"
          aria-label="@"
          onClick={() => setMentionOpen((v) => !v)}
          className="h-8 w-8 shrink-0 p-0 text-foreground-muted hover:text-foreground"
        >
          <AtSign className="size-4" />
        </Button>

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
          rows={1}
          placeholder={t("teamChat.room.composerPlaceholder")}
          className="max-h-36 min-h-[36px] min-w-0 flex-1 resize-none bg-transparent py-1 text-ui-base text-foreground placeholder:text-foreground-subtlest focus:outline-none"
        />

        <Button
          type="button"
          size="sm"
          data-testid="team-room-send-btn"
          disabled={(!text.trim() && attachments.length === 0) || sending || staging}
          onClick={() => void handleSubmit()}
          className="h-8 shrink-0 gap-1"
        >
          <Send className="size-3.5" />
          <span className="hidden sm:inline">
            {staging ? t("teamChat.room.attachmentUploading") : t("teamChat.room.composerSend")}
          </span>
        </Button>
      </div>

      <p className="mt-1 text-ui-xs text-foreground-subtlest">{t("teamChat.room.zeroEchoHint")}</p>
    </div>
  );
}
