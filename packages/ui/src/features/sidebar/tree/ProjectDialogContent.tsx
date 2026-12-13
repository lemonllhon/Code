import type { ComponentProps, DragEvent } from "react";
import { DialogContent } from "@/components/ui/dialog.js";
import { cn } from "@/shared/lib/utils.js";

const pageIds = {
  "existing-project": "existing-project-folder-picker",
  remote: "remote-project-folder-picker",
  git: "git-repository-wizard",
} as const;

// 中文依据：项目弹框通过 Portal 挂载，但文件拖拽仍会冒泡到会话祖先和全局输入框监听器；内容与遮罩都要截住。
function isolateFiles(event: DragEvent<HTMLDivElement>) {
  if (!Array.from(event.dataTransfer.types).includes("Files")) return;
  event.preventDefault();
  event.stopPropagation();
}
export function ProjectDialogContent({
  className,
  page = "form",
  "data-testid": formId,
  onWizardEscape,
  onDragEnter,
  onDragOver,
  onDragLeave,
  onDrop,
  onEscapeKeyDown,
  ...props
}: ComponentProps<typeof DialogContent> & {
  page?: "form" | keyof typeof pageIds;
  "data-testid"?: string;
  onWizardEscape?(): void;
}) {
  const wizard = page === "git";
  return (
    <DialogContent
      data-testid={page === "form" ? formId : pageIds[page]}
      showCloseButton={!wizard}
      onPointerDownOutside={wizard ? (event) => event.preventDefault() : undefined}
      overlayProps={{
        onDragEnter: isolateFiles,
        onDragOver: isolateFiles,
        onDragLeave: isolateFiles,
        onDrop: isolateFiles,
      }}
      className={cn(
        // 通用弹框的时长类也会过渡宽高。项目子页应直接更新尺寸，保留整体开关动画。
        "transition-none",
        wizard
          ? "flex h-[calc(100dvh-2rem)] max-h-168 w-[calc(100vw-2rem)] max-w-4xl flex-col gap-0 overflow-hidden p-0 md:flex-row"
          : // 保持 28rem 紧凑外壳，内部通过弹性 flex 列表独占滚动，避免编辑项目出现外层嵌套滚动条与底部裁切。
            "flex h-[min(28rem,calc(100dvh-2rem))] max-w-2xl flex-col gap-4 overflow-hidden p-6 max-sm:inset-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-full max-sm:translate-0 max-sm:rounded-none",
        page !== "form" && !wizard && "h-[min(38rem,calc(100dvh-2rem))] max-w-3xl",
        className,
      )}
      onDragEnter={(event) => {
        onDragEnter?.(event);
        isolateFiles(event);
      }}
      onDragOver={(event) => {
        onDragOver?.(event);
        isolateFiles(event);
      }}
      onDragLeave={(event) => {
        onDragLeave?.(event);
        isolateFiles(event);
      }}
      onDrop={(event) => {
        onDrop?.(event);
        isolateFiles(event);
      }}
      onEscapeKeyDown={(event) => {
        if (wizard) {
          event.preventDefault();
          onWizardEscape?.();
          return;
        }
        // 键盘拖拽时 Escape 由排序 owner 取消手势，不能同时关闭项目草稿。
        if (
          event.target instanceof Element &&
          event.target.closest('[data-project-sort-handle][data-dragging="true"]')
        ) {
          event.preventDefault();
          return;
        }
        // 中文依据：Radix 在 document capture 阶段处理 Escape，先阻止弹框关闭，再由目录行收起输入和还焦。
        if (event.target instanceof Element && event.target.hasAttribute("data-project-purpose")) {
          event.preventDefault();
          return;
        }
        onEscapeKeyDown?.(event);
      }}
      {...props}
    />
  );
}
