import { FileText, X } from "lucide-react";
import type { TeamMessageAttachment } from "@lcode/shared";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { ComposerImageHoverPreview } from "@/features/composer/core/ComposerImageHoverPreview.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { isCoarseTouchDevice } from "@/shared/lib/pickerFocus.js";

export function TeamComposerAttachmentStrip({
  attachments,
  onRemove,
}: {
  attachments: readonly TeamMessageAttachment[];
  onRemove: (attachmentId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const removeLabel = intl.formatMessage({ id: "teamChat.room.removeAttachment" });
  if (attachments.length === 0) return null;

  return (
    <div data-testid="team-composer-attachments" className="flex flex-wrap items-center gap-2">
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
              aria-label={removeLabel}
              onClick={() => onRemove(att.id)}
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
              aria-label={removeLabel}
              onClick={() => onRemove(att.id)}
              className="text-foreground-subtlest hover:text-destructive"
            >
              <X className="size-3" />
            </button>
          </span>
        ),
      )}
    </div>
  );
}
