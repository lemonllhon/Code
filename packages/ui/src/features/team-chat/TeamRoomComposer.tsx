import { useRef, useState } from "react";
import { AtSign, RefreshCw, Send } from "lucide-react";
import type { TeamMember, TeamRoom } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";

export interface TeamRoomComposerProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  onSend: (text: string) => Promise<void>;
  onQuickContinue: () => Promise<void>;
}

export function TeamRoomComposer({
  room,
  members,
  onSend,
  onQuickContinue,
}: TeamRoomComposerProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isPaused = room.status === "paused_rate_limit" || room.status === "paused_stagnant";

  const insertMention = (handle: string) => {
    setText((prev) => {
      const cleaned = prev.endsWith("@") ? prev.slice(0, -1) : prev;
      const prefix = cleaned && !cleaned.endsWith(" ") ? `${cleaned} ` : cleaned;
      return `${prefix}@${handle} `;
    });
    setMentionOpen(false);
    textareaRef.current?.focus();
  };

  const handleSubmit = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      setText("");
      setMentionOpen(false);
      await onSend(trimmed);
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      data-testid="team-room-composer"
      className="relative border-t border-border bg-background px-3 py-2.5 md:px-5"
    >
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

      <div className="flex items-end gap-2 rounded-xl border border-border bg-surface-subtle/50 px-2.5 py-2 focus-within:border-primary/60">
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
          disabled={!text.trim() || sending}
          onClick={() => void handleSubmit()}
          className="h-8 shrink-0 gap-1"
        >
          <Send className="size-3.5" />
          <span className="hidden sm:inline">{t("teamChat.room.composerSend")}</span>
        </Button>
      </div>

      <p className="mt-1 text-ui-xs text-foreground-subtlest">{t("teamChat.room.zeroEchoHint")}</p>
    </div>
  );
}
