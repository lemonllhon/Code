import type { ReactNode } from "react";
import {
  Attachment,
  type AttachmentProps,
} from "@/features/conversation/markdown-elements/attachments.js";

export function ComposerAttachmentCard({
  actions,
  children,
  onOpen,
  openLabel,
  ...props
}: AttachmentProps & { actions: ReactNode }) {
  return (
    <Attachment {...props}>
      <div className="relative flex h-full min-w-0 items-center gap-2 rounded-md">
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
      {actions}
    </Attachment>
  );
}
