import { Code2Icon, MessageSquareTextIcon, Trash2Icon } from "lucide-react";
import type { AttachmentHoverCardContentProps } from "@/components/ai-elements/attachments.js";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useRestorePromptEditorFocus } from "@/prompt-editor/editorFocus.js";
import type { CodeCommentComposerAttachment } from "@/lib/codeCommentContext.js";
import { ContextAttachmentPill } from "@/v4/composer/ContextAttachmentPill.js";

function getContextKey(comment: CodeCommentComposerAttachment) {
  return `${comment.workspaceIdentity?.trim() || comment.workspacePath}\0${comment.id}`;
}

export function CodeCommentAttachmentChip({
  comments,
  contentAlign = "start",
  onRemove,
  onRemoveAll,
}: {
  comments: readonly CodeCommentComposerAttachment[];
  contentAlign?: AttachmentHoverCardContentProps["align"];
  onRemove?: (comment: CodeCommentComposerAttachment) => void;
  onRemoveAll?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const restoreEditorFocus = useRestorePromptEditorFocus();
  if (comments.length === 0) return null;

  const label = intl.formatMessage(
    {
      id: comments.length === 1 ? "chat.codeComments.one" : "chat.codeComments.many",
    },
    { count: String(comments.length) },
  );
  const removeLabel = intl.formatMessage({ id: "chat.codeComments.remove" });

  return (
    <ContextAttachmentPill
      contentAlign={contentAlign}
      icon={<MessageSquareTextIcon className="size-4 shrink-0 text-foreground-subtle" />}
      label={label}
      onRemoveAll={onRemoveAll}
      restoreEditorFocus={restoreEditorFocus}
      removeLabel={removeLabel}
    >
      {comments.map((comment) => {
        const lineLabel =
          comment.startLine === comment.endLine
            ? `L${comment.startLine}`
            : `L${comment.startLine}-L${comment.endLine}`;
        return (
          <div
            key={getContextKey(comment)}
            className="flex min-h-7 cursor-default gap-2 rounded-lg px-2 py-1 text-ui-base/relaxed text-foreground hover:bg-menu-hover"
          >
            <Code2Icon className="mt-1 size-4 shrink-0 text-foreground-subtle" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{comment.sourceTitle}</span>
                <span className="shrink-0 font-mono text-ui-base text-foreground-subtle">
                  {lineLabel}
                </span>
              </div>
              <div className="truncate font-mono text-ui-base text-foreground-subtlest">
                {comment.sourcePath ?? comment.sourceTitle}
              </div>
              {comment.comment.trim() ? (
                <div className="line-clamp-2 text-ui-base/relaxed text-foreground-subtle">
                  {comment.comment}
                </div>
              ) : null}
            </div>
            {onRemove ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="mt-0.5 shrink-0 rounded-sm text-foreground-subtle"
                aria-label={removeLabel}
                title={removeLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.detail === 0 && comments.length === 1) restoreEditorFocus?.();
                  onRemove(comment);
                }}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            ) : null}
          </div>
        );
      })}
    </ContextAttachmentPill>
  );
}
