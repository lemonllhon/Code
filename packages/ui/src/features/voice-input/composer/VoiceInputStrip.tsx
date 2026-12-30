import { AlertTriangleIcon, CheckIcon, Settings2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { VoiceActiveDictationState } from "../model/voiceInputTypes.js";

function resolveErrorCopy(
  errorCode: string | null,
  errorMessage: string | null,
  text: (id: string) => string,
): string {
  if (errorMessage) return errorMessage;
  switch (errorCode) {
    case "backend_unavailable":
      return text("voiceInput.composer.error.backendUnavailable");
    case "no_available_channel":
      return text("voiceInput.composer.error.noChannel");
    case "permission_denied":
      return text("voiceInput.composer.error.permissionDenied");
    case "device_unavailable":
      return text("voiceInput.composer.error.deviceUnavailable");
    case "busy":
      return text("voiceInput.composer.error.busy");
    case "network_error":
      return text("voiceInput.composer.error.network");
    case "timeout":
      return text("voiceInput.composer.error.timeout");
    case "rate_limited":
      return text("voiceInput.composer.error.rateLimited");
    case "unknown_paid_outcome":
      return text("voiceInput.composer.error.unknownPaidOutcome");
    default:
      return text("voiceInput.composer.error.generic");
  }
}

/**
 * 方案 A 无框贴边辅助条：
 * - 空框录音时实时预览直接进入 LexicalChatInput 的 inline overlay，此处返回 null；
 * - 已有草稿录音时仅在正文下方渲染无框细线预览行，避免遮挡原文或出现双层嵌套框；
 * - 编辑冲突与错误态以无圆角贴边细线提示条呈现。
 */
export function VoiceInputStrip({
  state,
  hasDraftText = false,
  onInsertConflictAtCursor,
  onDiscardConflict,
  onAdoptPreview,
  onOpenSettings,
  onDismissError,
}: {
  state: VoiceActiveDictationState;
  hasDraftText?: boolean;
  onCancel?: () => void;
  onStop?: () => void;
  onInsertConflictAtCursor: () => void;
  onDiscardConflict: () => void;
  onAdoptPreview: () => void;
  onOpenSettings: () => void;
  onDismissError: () => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });

  if (state.phase === "idle") {
    return null;
  }

  if (state.phase === "conflict" && state.conflict) {
    return (
      <div
        role="region"
        aria-live="polite"
        data-testid="voice-input-conflict-banner"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-warning/35 bg-warning/10 -mx-3 px-3 py-2 text-ui-xs"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <AlertTriangleIcon className="size-3.5 shrink-0 text-warning" />
            <span>{text("voiceInput.composer.conflictTitle")}</span>
          </div>
          <p className="truncate text-foreground-subtle">{state.conflict.text}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="voice-conflict-discard"
            onClick={onDiscardConflict}
          >
            <XIcon className="size-3.5" />
            <span>{text("voiceInput.composer.discard")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="voice-conflict-insert"
            onClick={onInsertConflictAtCursor}
          >
            <CheckIcon className="size-3.5" />
            <span>{text("voiceInput.composer.insertAtCursor")}</span>
          </Button>
        </div>
      </div>
    );
  }

  if (state.phase === "error") {
    return (
      <div
        role="alert"
        data-testid="voice-input-error-banner"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-destructive/30 bg-destructive/10 -mx-3 px-3 py-2 text-ui-xs"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="leading-5 text-foreground [overflow-wrap:anywhere]">
            {resolveErrorCopy(state.errorCode, state.errorMessage, text)}
          </p>
          {state.canAdoptPreview && state.interimText ? (
            <p className="truncate text-foreground-subtle">{state.interimText}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {state.canAdoptPreview && state.interimText ? (
            <Button
              type="button"
              size="sm"
              data-testid="voice-adopt-preview"
              onClick={onAdoptPreview}
            >
              <span>{text("voiceInput.composer.adoptPreview")}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="voice-error-open-settings"
            onClick={onOpenSettings}
          >
            <Settings2Icon className="size-3.5" />
            <span>{text("voiceInput.composer.openSettings")}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={text("voiceInput.composer.dismiss")}
            onClick={onDismissError}
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>
    );
  }

  // 空草稿时实时预览已直接覆盖在编辑器占位位置，不再在工具栏上方占第二行。
  if (!hasDraftText || !state.interimText) {
    return null;
  }

  return (
    <div
      data-testid="voice-input-interim-preview"
      className="flex min-w-0 items-baseline gap-2 border-t border-border/55 pt-1.5 text-ui-sm leading-5"
    >
      <span className="shrink-0 text-ui-xs font-medium text-foreground-subtlest">
        {text("voiceInput.composer.previewLabel")}
      </span>
      <span className="min-w-0 flex-1 break-words">
        <span className="lcode-voice-interim-text">{state.interimText}</span>
        <span aria-hidden="true" className="lcode-voice-caret" />
      </span>
    </div>
  );
}
