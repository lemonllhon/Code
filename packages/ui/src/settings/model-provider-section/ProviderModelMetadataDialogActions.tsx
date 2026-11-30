import { Loader2Icon, CircleAlertIcon, CheckCircle2Icon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { DialogContent } from "@/components/ui/dialog.js";
import { Switch } from "@/components/ui/switch.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { ModelConfigHelp } from "@/settings/model-provider-section/ModelConfigHelp.js";

export function ProviderModelMetadataDialogPanel({
  testId,
  children,
}: {
  testId?: string;
  children: ReactNode;
}) {
  return (
    <DialogContent
      // overflow-hidden 仍允许聚焦触发外层滚动；语言换行后曾滚走标题。仅正文滚动，外框只裁切。
      className="w-[min(64rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto_auto] overflow-clip"
      onEscapeKeyDown={(event) => {
        // Radix 在文档捕获阶段处理 Escape；就地编辑的取消应由输入框消费。
        if (
          event.target instanceof HTMLElement &&
          event.target.hasAttribute("data-model-reasoning-level-input")
        ) {
          event.preventDefault();
        }
      }}
      data-no-model-drag="true"
      data-testid={testId}
    >
      {children}
    </DialogContent>
  );
}

export function ModelConfigRestoreButton({
  disabled,
  onRestore,
}: {
  disabled: boolean;
  onRestore?: () => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0 px-0 text-ui-sm text-foreground-subtle underline underline-offset-4 hover:bg-transparent"
      disabled={disabled}
      onClick={onRestore}
    >
      {intl.formatMessage({ id: "settings.modelProvider.resetForm" })}
    </Button>
  );
}

export function ModelConfigDraftFeedback({
  error,
  matched,
  reserved,
}: {
  error?: string | null;
  matched?: boolean;
  reserved?: boolean;
}) {
  const { intl } = useLCodeIntl();
  // 模型 ID 失焦会异步显示匹配反馈。预留反馈高度，避免指针按下和抬起之间按钮移位。
  if (!error && !matched) return reserved ? <div className="min-h-10" aria-hidden="true" /> : null;
  const Icon = error ? CircleAlertIcon : CheckCircle2Icon;
  return (
    <div
      role={error ? "alert" : "status"}
      className={
        error
          ? "flex min-h-10 items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive"
          : "flex min-h-10 items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-success"
      }
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="text-ui-sm font-medium">
        {error ?? intl.formatMessage({ id: "settings.modelProvider.modelDefaultsLoaded" })}
      </span>
    </div>
  );
}

export function ModelSmartConfigSwitch({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { intl } = useLCodeIntl();
  const label = intl.formatMessage({ id: "settings.modelProvider.followRecommendedConfig" });
  return (
    <div
      data-model-recommended-config="true"
      className="flex shrink-0 items-center justify-start gap-2 pt-2 text-ui-base text-foreground"
    >
      <span className="inline-flex items-center whitespace-nowrap">
        {label}
        <ModelConfigHelp field="followRecommendedConfig" />
      </span>
      <Switch disabled={disabled} aria-label={label} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export function ProviderModelMetadataDialogActions({
  saveLabel,
  cancelLabel,
  saving,
  onSave,
  onCancel,
  leadingAction,
}: {
  saveLabel: string;
  cancelLabel: string;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  leadingAction?: ReactNode;
}) {
  return (
    <div data-model-settings-footer="true" className="flex items-center justify-between gap-2 pt-1">
      {leadingAction}
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="lg" disabled={saving} onClick={onCancel}>
          {cancelLabel}
        </Button>
        <Button type="button" variant="default" size="lg" disabled={saving} onClick={onSave}>
          {saving ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}
