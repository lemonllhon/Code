import type { ReactNode } from "react";
import { ExternalLinkIcon } from "lucide-react";
import type { FileTextSlice } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatPreviewByteSize } from "@/features/preview/model/textPreviewPolicy.js";

interface PreviewPaneTruncatedShellProps {
  filePreview: Pick<FileTextSlice, "bytesRead" | "totalBytes" | "truncated">;
  onOpenInEditor?: () => void;
  openInEditorLabel?: string;
  children: ReactNode;
}

export function PreviewPaneTruncatedShell({
  filePreview,
  onOpenInEditor,
  openInEditorLabel,
  children,
}: PreviewPaneTruncatedShellProps) {
  const { intl, locale } = useLCodeIntl();
  if (!filePreview.truncated) {
    return children;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        data-preview-truncated-notice
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2 text-ui-sm text-foreground-subtle"
      >
        <span className="min-w-0">
          {intl.formatMessage(
            { id: "codeViewer.truncatedNotice" },
            {
              previewSize: formatPreviewByteSize(filePreview.bytesRead, locale),
              totalSize: formatPreviewByteSize(filePreview.totalBytes, locale),
            },
          )}
        </span>
        {onOpenInEditor ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="shrink-0"
            onClick={onOpenInEditor}
          >
            <ExternalLinkIcon className="size-3.5" data-icon="inline-start" />
            <span>
              {openInEditorLabel ?? intl.formatMessage({ id: "chat.changeSummary.openInEditor" })}
            </span>
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}
