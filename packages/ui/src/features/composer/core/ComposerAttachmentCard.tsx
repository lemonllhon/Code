import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { TID_V4_ATTACHMENT_UPLOAD_RETRY, testId } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Attachment,
  type AttachmentProps,
} from "@/features/conversation/markdown-elements/attachments.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { isCoarseTouchDevice } from "@/shared/lib/pickerFocus.js";
import { cn } from "@/shared/lib/utils.js";

export function ComposerAttachmentActions({
  attachmentId,
  failed,
  isMedia,
  retryLabel,
  removeLabel,
  extraLeading,
  onRetry,
  onRemove,
}: {
  attachmentId: string;
  failed: boolean;
  isMedia: boolean;
  retryLabel: string;
  removeLabel: string;
  extraLeading?: ReactNode;
  onRetry: () => void;
  onRemove: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  if (isMedia) {
    return (
      <>
        {failed ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            data-testid={testId(TID_V4_ATTACHMENT_UPLOAD_RETRY, attachmentId)}
            aria-label={retryLabel}
            className="group/retry absolute -bottom-3 -left-3 z-20 size-8 rounded-full p-0 hover:bg-transparent"
            onClick={onRetry}
          >
            <span className="grid size-5 place-items-center rounded-full border border-border bg-surface/95 text-destructive shadow-xs transition-colors group-hover/retry:bg-hover">
              <RotateCcwIcon className="size-3" />
            </span>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          data-composer-attachment-remove={attachmentId}
          aria-label={removeLabel}
          className="group/remove absolute -right-3 -top-3 z-20 size-8 rounded-full p-0 hover:bg-transparent"
          onClick={onRemove}
        >
          <span className="grid size-5 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm ring-2 ring-surface transition-colors group-hover/remove:bg-primary/85">
            <XIcon className="size-3" />
          </span>
        </Button>
      </>
    );
  }
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {extraLeading}
      {failed ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          data-testid={testId(TID_V4_ATTACHMENT_UPLOAD_RETRY, attachmentId)}
          aria-label={retryLabel}
          className="text-destructive"
          onClick={onRetry}
        >
          <RotateCcwIcon className="size-3.5" />
        </Button>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-md"
        data-composer-attachment-remove={attachmentId}
        aria-label={removeLabel}
        onClick={onRemove}
      >
        <XIcon className="size-3.5" />
      </Button>
    </div>
  );
}

export function ComposerAttachmentCard({
  actions,
  children,
  onOpen,
  openLabel,
  overlayActions = false,
  hoverPreview,
  ...props
}: AttachmentProps & {
  actions: ReactNode;
  /** 媒体缩略图将移除/重试按钮叠加在角标位置，避免右侧出现多余空白条。 */
  overlayActions?: boolean;
  /** 桌面端非触屏悬停时弹出的放大预览内容（含文件名及编排归属信息）。 */
  hoverPreview?: ReactNode;
}) {
  const previewBody = (
    <div
      className={cn(
        "relative flex h-full min-w-0 items-center rounded-md",
        overlayActions ? "w-full justify-center" : "gap-2",
      )}
    >
      {children}
      {/* 预览按钮和卡片操作并列，键盘激活删除或重试时不会打开预览。 */}
      {onOpen && (
        <button
          type="button"
          aria-label={openLabel}
          onClick={onOpen}
          className="absolute inset-0 cursor-pointer rounded-md hover:bg-hover/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        />
      )}
    </div>
  );

  const shouldEnableHover = Boolean(hoverPreview) && !isCoarseTouchDevice();

  return (
    <Attachment {...props}>
      {shouldEnableHover ? (
        <HoverCard openDelay={160} closeDelay={80}>
          <HoverCardTrigger asChild>{previewBody}</HoverCardTrigger>
          <HoverCardContent
            side="top"
            align="start"
            sideOffset={8}
            className="w-auto max-w-80 border border-border bg-popover p-2 shadow-lg"
            data-testid="composer-attachment-hover-preview"
          >
            {hoverPreview}
          </HoverCardContent>
        </HoverCard>
      ) : (
        previewBody
      )}
      {actions}
    </Attachment>
  );
}
