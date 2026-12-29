import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { VoiceActiveDictationState } from "../model/voiceInputTypes.js";

/**
 * 空输入框录音时的原地预览覆盖层（纯 DOM overlay，不写入 Lexical 正文或草稿）。
 * 将临时识别文字直接贴合在占位符位置，以虚线下划线与闪烁光标提示“尚未定稿”。
 */
export function VoiceInputInlinePreview({ state }: { state: VoiceActiveDictationState }) {
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });

  if (state.interimText) {
    return (
      <span
        data-testid="voice-input-interim-preview"
        className="text-ui-base leading-5 break-words"
      >
        <span className="lcode-voice-interim-text">{state.interimText}</span>
        <span aria-hidden="true" className="lcode-voice-caret" />
      </span>
    );
  }

  const hint =
    state.phase === "connecting"
      ? text("voiceInput.composer.connecting")
      : state.phase === "finalizing"
        ? text("voiceInput.composer.finalizing")
        : state.isBatchOnly
          ? text("voiceInput.composer.batchRecordingHint")
          : text("voiceInput.composer.listeningPlaceholder");

  return (
    <span className="text-ui-base leading-5 text-foreground-subtlest">
      <span>{hint}</span>
      {state.phase === "recording" ? (
        <span aria-hidden="true" className="lcode-voice-caret" />
      ) : null}
    </span>
  );
}
