import { ArrowRightIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  VOICE_MAX_RECORDING_SECONDS,
  VOICE_WARNING_LAST_SECONDS,
  formatVoiceElapsed,
  voiceFailureLabel,
} from "../model/voiceInputDefaults.js";
import type { VoiceActiveDictationState } from "../model/voiceInputTypes.js";

const COMPACT_WAVE_WEIGHTS = [0.36, 0.62, 0.94, 0.54, 0.88, 0.46, 0.98, 0.66, 0.4] as const;

/**
 * 方案 A 工具栏融合声波胶囊：紧贴 `+` 按钮右侧，替代原中间嵌套大卡片。
 * 录音/连接/定稿期间与输入框保持同一水平工具栏高度，零额外垂直膨胀。
 */
export function VoiceInputToolbarPill({ state }: { state: VoiceActiveDictationState }) {
  const { intl } = useLCodeIntl();
  const text = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);

  const nearLimit =
    state.phase === "recording" &&
    state.elapsedSeconds >= VOICE_MAX_RECORDING_SECONDS - VOICE_WARNING_LAST_SECONDS;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="voice-input-active-strip"
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-2 rounded-full border px-2.5 py-1 text-ui-xs",
        nearLimit ? "border-warning/40 bg-warning/10" : "border-brand/30 bg-brand/10",
      )}
    >
      {state.phase === "connecting" || state.phase === "finalizing" ? (
        <Spinner className="size-3 shrink-0 text-brand" />
      ) : (
        <span
          aria-hidden="true"
          className="lcode-voice-pulse-dot size-2 shrink-0 rounded-full bg-destructive"
        />
      )}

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
          className="shrink-0 truncate max-w-32 rounded border border-border/75 bg-card/80 px-1.5 py-px text-ui-xs text-foreground-subtle"
          data-testid="voice-input-service-chip"
        >
          {state.channelName}
        </span>
      ) : null}

      {state.fallbackReason ? (
        <span
          className="inline-flex min-w-0 max-w-44 items-center gap-1 rounded border border-warning/35 bg-warning/10 px-1.5 py-px text-ui-xs text-warning"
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
        <span className="shrink-0 font-medium text-warning">
          {text("voiceInput.composer.lastSecondsWarning")}
        </span>
      ) : null}

      {state.phase === "recording" ? (
        <div
          className="flex h-3.5 shrink-0 items-center gap-[2.5px]"
          role="img"
          aria-label={text("voiceInput.composer.waveformLabel")}
          data-testid="voice-input-waveform"
        >
          {COMPACT_WAVE_WEIGHTS.map((weight, idx) => {
            const activeScale =
              state.audioLevel > 0.02
                ? Math.min(1, Math.max(0.24, state.audioLevel * weight * 1.45))
                : null;
            return (
              <span
                key={idx}
                className={cn(
                  "w-0.5 rounded-full bg-brand",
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
      ) : (
        <span className="truncate text-foreground-subtle">
          {text(
            state.phase === "connecting"
              ? "voiceInput.composer.connecting"
              : "voiceInput.composer.finalizing",
          )}
        </span>
      )}
    </div>
  );
}
