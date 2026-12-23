import { useEffect, useRef, useState } from "react";
import type { ITeamChatService } from "@lcode/services";
import type { TeamRoomDeletionPreview } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

function failureLabel(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("TEAM_DELETE_CONFLICT")) return "teamChat.delete.conflict";
  if (message.includes("TEAM_DELETE_CHANGED")) return "teamChat.delete.changed";
  if (message.includes("TEAM_DELETE_LOCKED")) return "teamChat.delete.locked";
  if (message.includes("TEAM_DELETE_BUSY")) return "teamChat.delete.busy";
  if (message.includes("TEAM_DELETE_UNAVAILABLE")) return "teamChat.delete.offline";
  return fallback;
}

export function useTeamRoomDeletion(
  service: ITeamChatService | null,
  onDeleted: (roomId: string) => void,
) {
  const [roomId, setRoomId] = useState<string | null>(null);
  return {
    requestDelete: setRoomId,
    dialog:
      service && roomId ? (
        <TeamRoomDeletionDialog
          key={roomId}
          service={service}
          roomId={roomId}
          onClose={() => setRoomId(null)}
          onDeleted={() => {
            setRoomId(null);
            onDeleted(roomId);
          }}
        />
      ) : null,
  };
}

function TeamRoomDeletionDialog({
  service,
  roomId,
  onClose,
  onDeleted,
}: {
  service: ITeamChatService;
  roomId: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [preview, setPreview] = useState<TeamRoomDeletionPreview | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  // 确认只对当前群和这次预览的范围有效。取消后迟到的预览不能替换下一次确认。
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const next = await service.previewRoomDeletion({ roomId });
        if (next.roomId !== roomId || !next.confirmationToken) throw new Error("Invalid preview");
        if (active) setPreview(next);
      } catch (error) {
        if (active) setPreviewError(failureLabel(error, "teamChat.delete.previewFailed"));
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [refresh, roomId, service]);

  function retryPreview() {
    setPreview(null);
    setPreviewError(null);
    setRefresh((count) => count + 1);
  }

  async function confirm() {
    if (inFlight.current || !preview) return;
    inFlight.current = true;
    setSubmitting(true);
    setFailure(null);
    try {
      await service.mutateRoom({
        kind: "delete",
        roomId,
        confirmationToken: preview.confirmationToken,
      });
    } catch (error) {
      // 部分会话可能已经永久清除，失败后必须重新取得实际进度和新的确认标识。
      setFailure(failureLabel(error, "teamChat.delete.failed"));
      retryPreview();
      inFlight.current = false;
      setSubmitting(false);
      return;
    }
    onDeleted();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !inFlight.current) onClose();
      }}
    >
      <DialogContent
        data-testid="team-room-delete-dialog"
        className="flex flex-col sm:max-w-md"
        showCloseButton={false}
      >
        <DialogHeader className="pr-0">
          <DialogTitle>
            {t(preview?.pending ? "teamChat.delete.resumeTitle" : "teamChat.delete.title")}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogDescription asChild>
            <div className="space-y-3 [overflow-wrap:anywhere]">
              {failure && !previewError ? (
                <p role="alert" className="text-destructive">
                  {t(failure)}
                </p>
              ) : null}
              {previewError ? (
                <p role="alert">{t(previewError)}</p>
              ) : !preview ? (
                <p role="status">{t("teamChat.delete.loading")}</p>
              ) : (
                <>
                  <div className="space-y-1 rounded-xl bg-surface p-3">
                    <p className="font-medium text-foreground">{preview.roomName}</p>
                    <p>
                      {t("teamChat.delete.counts", {
                        members: preview.memberCount,
                        sessions: preview.sessionCount,
                      })}
                    </p>
                    {preview.pending ? (
                      <p>
                        {t("teamChat.delete.progress", {
                          done: preview.completedCount,
                          total: preview.sessionCount,
                        })}
                      </p>
                    ) : null}
                    <p>
                      {preview.messageCount === null
                        ? t("teamChat.delete.messagesUnknown")
                        : t("teamChat.delete.messages", { count: preview.messageCount })}
                    </p>
                  </div>
                  {preview.hasActive ? (
                    <p className="font-medium text-foreground">{t("teamChat.delete.stopFirst")}</p>
                  ) : null}
                  <p>{t("teamChat.delete.scope")}</p>
                  <p className="text-ui-sm">{t("teamChat.delete.keep")}</p>
                </>
              )}
            </div>
          </DialogDescription>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={submitting} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {previewError ? (
            <Button onClick={retryPreview}>{t("teamChat.delete.retryPreview")}</Button>
          ) : preview ? (
            <Button
              data-testid="team-room-delete-confirm"
              variant="destructive"
              className="whitespace-normal"
              disabled={submitting}
              aria-busy={submitting}
              onClick={() => void confirm()}
            >
              {/* 继续清理时原会话仍可能有待确认项，按钮必须明确本次也会停止任务。 */}
              {t(
                submitting
                  ? "teamChat.delete.submitting"
                  : preview.hasActive
                    ? "teamChat.delete.stopAndDelete"
                    : preview.pending
                      ? "teamChat.delete.resume"
                      : "teamChat.delete.confirm",
              )}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
