import { AlertTriangleIcon, ArrowRightIcon, CheckIcon, Settings2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  VOICE_MAX_RECORDING_SECONDS,
  VOICE_WARNING_LAST_SECONDS,
  VOICE_WAVEFORM_BAR_COUNT,
  formatVoiceElapsed,
  voiceFailureLabel,
} from "../model/voiceInputDefaults.js";
import type { VoiceActiveDictationState } from "../model/voiceInputTypes.js";

const WAVE_BAR_WEIGHTS = [
  0.34, 0.58, 0.82, 0.52, 0.96, 0.68, 0.44, 0.9, 0.72, 0.48, 0.86, 0.62, 0.4, 0.76, 0.55, 0.36,
] as const;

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

export function VoiceInputStrip({
  state,
  onCancel,
  onStop,
  onInsertConflictAtCursor,
  onDiscardConflict,
  onAdoptPreview,
  onOpenSettings,
  onDismissError,
}: {
  state: VoiceActiveDictationState;
  onCancel: () => void;
  onStop: () => void;
  onInsertConflictAtCursor: () => void;
  onDiscardConflict: () => void;
  onAdoptPreview: () => void;
  onOpenSettings: () => void;
  onDismissError: () => void;
}) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);

  if (state.phase === "idle") {
    return null;
  }

  const nearLimit =
    state.phase === "recording" &&
    state.elapsedSeconds >= VOICE_MAX_RECORDING_SECONDS - VOICE_WARNING_LAST_SECONDS;

  if (state.phase === "conflict" && state.conflict) {
    return (
      <div
        role="region"
        aria-live="polite"
        data-testid="voice-input-conflict-banner"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-ui-xs"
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
            size="sm"
            data-testid="voice-conflict-insert"
            onClick={onInsertConflictAtCursor}
          >
            <CheckIcon className="size-3.5" />
            <span>{text("voiceInput.composer.insertAtCursor")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="voice-conflict-discard"
            onClick={onDiscardConflict}
          >
            <XIcon className="size-3.5" />
            <span>{text("voiceInput.composer.discard")}</span>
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
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-xs"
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

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="voice-input-active-strip"
      className="space-y-1.5 rounded-xl border border-border/80 bg-surface/55 px-3 py-2"
    >
      {state.interimText ? (
        <div className="flex min-w-0 items-baseline gap-2 text-ui-sm leading-5">
          <span className="shrink-0 rounded bg-brand/10 px-1.5 py-0.5 text-ui-xs font-medium text-brand">
            {text("voiceInput.composer.previewLabel")}
          </span>
          <span
            className="min-w-0 flex-1 break-words text-foreground"
            data-testid="voice-input-interim-preview"
          >
            {state.interimText}
          </span>
        </div>
      ) : state.phase === "connecting" ? (
        <div className="flex items-center gap-2 text-ui-xs text-foreground-subtle">
          <Spinner className="size-3.5" />
          <span>{text("voiceInput.composer.connecting")}</span>
        </div>
      ) : state.phase === "finalizing" ? (
        <div className="flex items-center gap-2 text-ui-xs text-foreground-subtle">
          <Spinner className="size-3.5" />
          <span>{text("voiceInput.composer.finalizing")}</span>
        </div>
      ) : state.isBatchOnly ? (
        <p className="text-ui-xs text-foreground-subtle">
          {text("voiceInput.composer.batchRecordingHint")}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              state.phase === "recording" ? "lcode-voice-pulse-dot bg-destructive" : "bg-brand",
            )}
          />
          <span
            className={cn(
              "shrink-0 font-mono text-ui-xs font-medium tabular-nums",
              nearLimit ? "text-warning" : "text-foreground",
            )}
            data-testid="voice-input-timer"
          >
            {formatVoiceElapsed(state.elapsedSeconds)}
          </span>
          {state.channelName ? (
            <span
              className="shrink-0 rounded-md border border-border/80 bg-card px-1.5 py-0.5 text-ui-xs text-foreground-subtle"
              data-testid="voice-input-service-chip"
            >
              {state.channelName}
            </span>
          ) : null}
          {state.fallbackReason ? (
            <span
              className="inline-flex min-w-0 items-center gap-1 rounded-md border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-ui-xs text-warning"
              data-testid="voice-input-fallback-chip"
            >
              <ArrowRightIcon className="size-3 shrink-0" />
              <span className="truncate">
                {text("voiceInput.composer.fallbackChip", {
                  reason: voiceFailureLabel(state.fallbackReason, text) ?? "",
                })}
              </span>
            </span>
          ) : null}
          {nearLimit ? (
            <span className="shrink-0 text-ui-xs font-medium text-warning">
              {text("voiceInput.composer.lastSecondsWarning")}
            </span>
          ) : null}

          {state.phase === "recording" ? (
            <div
              className="flex h-4 items-center gap-0.5"
              role="img"
              aria-label={text("voiceInput.composer.waveformLabel")}
              data-testid="voice-input-waveform"
            >
              {Array.from({ length: VOICE_WAVEFORM_BAR_COUNT }, (_, idx) => {
                const weight = WAVE_BAR_WEIGHTS[idx % WAVE_BAR_WEIGHTS.length] ?? 0.5;
                const activeScale =
                  state.audioLevel > 0.02
                    ? Math.min(1, Math.max(0.22, state.audioLevel * weight * 1.45))
                    : null;
                return (
                  <span
                    key={idx}
                    className={cn(
                      "w-0.5 rounded-full bg-brand/80",
                      activeScale === null && "lcode-voice-wave-bar",
                    )}
                    style={
                      activeScale !== null
                        ? { height: "100%", transform: `scaleY(${activeScale.toFixed(2)})` }
                        : { height: "100%", animationDelay: `${(idx % 6) * 110}ms` }
                    }
                  />
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="voice-input-cancel-button"
            onClick={onCancel}
          >
            {text("voiceInput.composer.cancel")}
          </Button>
          {state.phase === "recording" || state.phase === "connecting" ? (
            <Button type="button" size="sm" data-testid="voice-input-stop-button" onClick={onStop}>
              {text("voiceInput.composer.stop")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
