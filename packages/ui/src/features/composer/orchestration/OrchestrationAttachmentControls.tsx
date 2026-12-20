import { Check, ImageIcon, Paperclip, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { isCoarseTouchDevice } from "@/shared/lib/pickerFocus.js";
import { cn } from "@/shared/lib/utils.js";
import {
  type ComposerOrchestration,
  type OrchestrationAttachmentMeta,
  useDispatchLabels,
} from "./useComposerOrchestration.js";

/** 返回某附件在当前编排中的归属步骤明细（空数组代表全部步骤共享）。 */
export function resolveAttachmentStepEntries(
  control: ComposerOrchestration | undefined,
  attachmentId: string,
): Array<{ taskId: string; stageIndex: number; label: string }> {
  if (!control?.enabled || !control.plan?.stages.length) return [];
  const bound = control.attachmentScopes[attachmentId];
  if (!bound?.length) return [];
  const entries: Array<{ taskId: string; stageIndex: number; label: string }> = [];
  control.plan.stages.forEach((stage, stageIndex) => {
    for (const task of stage) {
      if (bound.includes(task.id)) {
        entries.push({
          taskId: task.id,
          stageIndex,
          label: control.executorLabelOf(task),
        });
      }
    }
  });
  return entries;
}

/** 鼠标悬停图片缩略图时的放大预览内容：展示大图、文件名与当前编排使用归属。 */
export function ComposerImageHoverPreview({
  src,
  filename,
  control,
  attachmentId,
}: {
  src: string;
  filename: string;
  control?: ComposerOrchestration;
  attachmentId: string;
}) {
  const t = useDispatchLabels();
  const hasSteps = Boolean(control?.enabled && control.tasks.length > 0);
  const stepEntries = resolveAttachmentStepEntries(control, attachmentId);

  return (
    <div className="flex max-w-72 flex-col gap-1.5">
      <div className="overflow-hidden rounded-md border border-border/70 bg-background">
        <img src={src} alt={filename} className="max-h-56 w-full max-w-72 object-contain" />
      </div>
      <div className="truncate text-ui-xs font-medium text-foreground" title={filename}>
        {filename}
      </div>
      {hasSteps ? (
        <div className="flex flex-wrap items-center gap-1 border-t border-border/60 pt-1 text-ui-xs">
          <span className="text-foreground-subtle">{t("attachmentScopeUsedIn")}:</span>
          {stepEntries.length === 0 ? (
            <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">
              {t("attachmentScopeSharedDetail")}
            </span>
          ) : (
            stepEntries.map((entry) => (
              <span
                key={entry.taskId}
                className="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
              >
                {t("stage", { index: entry.stageIndex + 1 })} · {entry.label}
              </span>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

/** 附件卡片上的多选步骤归属按钮：支持「全部步骤共享」或同时勾选归属多个步骤。 */
export function OrchestrationAttachmentScopeChip({
  control,
  attachmentId,
  compact = false,
}: {
  control: ComposerOrchestration;
  attachmentId: string;
  compact?: boolean;
}) {
  const t = useDispatchLabels();
  if (!control.enabled || !control.plan?.stages.length) return null;

  const entries = resolveAttachmentStepEntries(control, attachmentId);
  const isShared = entries.length === 0;
  const uniqueStages = [...new Set(entries.map((entry) => entry.stageIndex + 1))];
  const badgeText = isShared
    ? t("attachmentScopeShared")
    : uniqueStages.length === 1
      ? t("attachmentScopeStep", { stage: uniqueStages[0]! })
      : t("attachmentScopeMulti", { stages: uniqueStages.join("+") });

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={`orchestration-attachment-scope-${attachmentId}`}
          title={t("attachmentScopeToggleTitle")}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className={cn(
            "inline-flex max-w-full cursor-pointer items-center justify-center gap-0.5 truncate rounded-md border px-1.5 py-0.5 text-ui-xs transition-colors",
            compact ? "h-5 text-[10px] leading-none" : "h-6",
            isShared
              ? "border-border bg-muted/60 text-foreground-subtle hover:bg-hover hover:text-foreground"
              : "border-primary/40 bg-primary/10 font-medium text-primary hover:bg-primary/15",
          )}
        >
          <span className="truncate">{badgeText}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="w-60 space-y-1 p-1.5"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-2 py-1 text-ui-xs font-medium text-foreground-subtle">
          {t("attachmentScopeToggleTitle")}
        </div>
        <button
          type="button"
          data-testid={`orchestration-attachment-scope-shared-${attachmentId}`}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm hover:bg-hover",
            isShared && "bg-selected font-medium",
          )}
          onClick={() => control.setAttachmentShared(attachmentId)}
        >
          <Sparkles className="size-3.5 shrink-0 text-foreground-subtle" />
          <span className="min-w-0 flex-1 truncate">{t("attachmentScopeSharedDetail")}</span>
          {isShared ? <Check className="size-3.5 shrink-0" /> : null}
        </button>
        <div className="my-1 border-t border-border/70" />
        <div className="max-h-48 space-y-0.5 overflow-y-auto">
          {control.plan.stages.map((stage, stageIndex) =>
            stage.map((task) => {
              const checked = (control.attachmentScopes[attachmentId] ?? []).includes(task.id);
              const label = control.executorLabelOf(task);
              return (
                <button
                  key={task.id}
                  type="button"
                  data-testid={`orchestration-attachment-scope-task-${attachmentId}-${task.id}`}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm hover:bg-hover",
                    checked && "bg-selected font-medium",
                  )}
                  onClick={() => control.toggleAttachmentTask(attachmentId, task.id)}
                >
                  <span className="shrink-0 font-mono text-ui-xs text-foreground-subtle">
                    {stageIndex + 1}.
                  </span>
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  {checked ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
                </button>
              );
            }),
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 步骤卡片内直接点选本轮图片与文件的轻量控件（含微缩预览与桌面悬停放大）。 */
export function OrchestrationStepAttachmentPicker({
  control,
  taskId,
}: {
  control: ComposerOrchestration;
  taskId: string;
}) {
  const t = useDispatchLabels();
  const all = control.attachments;
  if (all.length === 0) return null;

  const bound = all.filter((att) => (control.attachmentScopes[att.id] ?? []).includes(taskId));
  const hoverEnabled = !isCoarseTouchDevice();

  return (
    <div className="flex flex-wrap items-center gap-1" onClick={(event) => event.stopPropagation()}>
      {bound.map((att) => (
        <StepAttachmentChip
          key={att.id}
          attachment={att}
          control={control}
          hoverEnabled={hoverEnabled}
        />
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid={`orchestration-step-attach-${taskId}`}
            className="h-6 gap-1 rounded-md border border-dashed border-border/80 px-1.5 text-ui-xs text-foreground-subtle hover:border-border hover:text-foreground"
          >
            <Paperclip className="size-3" aria-hidden="true" />
            <span>{t("bindAttachmentsButton")}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" side="top" className="w-64 space-y-1 p-1.5">
          <div className="px-2 py-1 text-ui-xs font-medium text-foreground-subtle">
            {t("bindAttachmentsTitle")}
          </div>
          <div className="max-h-52 space-y-0.5 overflow-y-auto">
            {all.map((att) => {
              const checked = (control.attachmentScopes[att.id] ?? []).includes(taskId);
              const shared = !control.attachmentScopes[att.id]?.length;
              return (
                <button
                  key={att.id}
                  type="button"
                  data-testid={`orchestration-step-attach-item-${taskId}-${att.id}`}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm hover:bg-hover",
                    checked && "bg-selected font-medium",
                  )}
                  onClick={() => control.toggleAttachmentTask(att.id, taskId)}
                >
                  {att.isImage && att.objectUrl ? (
                    <img
                      src={att.objectUrl}
                      alt={att.filename}
                      className="size-6 shrink-0 rounded object-cover"
                    />
                  ) : (
                    <Paperclip className="size-3.5 shrink-0 text-foreground-subtle" />
                  )}
                  <span className="min-w-0 flex-1 truncate">{att.filename}</span>
                  {checked ? (
                    <Check className="size-3.5 shrink-0 text-primary" />
                  ) : shared ? (
                    <span className="shrink-0 text-ui-xs text-foreground-subtlest">
                      {t("attachmentScopeShared")}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function StepAttachmentChip({
  attachment,
  control,
  hoverEnabled,
}: {
  attachment: OrchestrationAttachmentMeta;
  control: ComposerOrchestration;
  hoverEnabled: boolean;
}) {
  const chip = (
    <span className="inline-flex max-w-36 items-center gap-1 rounded-md border border-border/80 bg-muted/50 px-1.5 py-0.5 text-ui-xs text-foreground">
      {attachment.isImage && attachment.objectUrl ? (
        <img
          src={attachment.objectUrl}
          alt={attachment.filename}
          className="size-3.5 shrink-0 rounded-xs object-cover"
        />
      ) : attachment.isImage ? (
        <ImageIcon className="size-3 shrink-0 text-foreground-subtle" />
      ) : (
        <Paperclip className="size-3 shrink-0 text-foreground-subtle" />
      )}
      <span className="truncate">{attachment.filename}</span>
    </span>
  );

  if (!hoverEnabled || !attachment.isImage || !attachment.objectUrl) return chip;

  return (
    <HoverCard openDelay={160} closeDelay={80}>
      <HoverCardTrigger asChild>{chip}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="start"
        sideOffset={6}
        className="w-auto max-w-80 border border-border bg-popover p-2 shadow-lg"
      >
        <ComposerImageHoverPreview
          src={attachment.objectUrl}
          filename={attachment.filename}
          control={control}
          attachmentId={attachment.id}
        />
      </HoverCardContent>
    </HoverCard>
  );
}
