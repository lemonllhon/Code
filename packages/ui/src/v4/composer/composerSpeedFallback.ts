import type { SessionConfigState } from "@lcode/shared/lcode-protocol-v4";
import type { V4ComposerDraft } from "./composerDraftStore.js";

export function applyComposerSpeedFallback(
  draft: V4ComposerDraft,
  fallback: SessionConfigState["speedFallback"],
): V4ComposerDraft {
  if (!fallback || draft.lastSpeedFallbackId === fallback.eventId) return draft;
  const next = { ...draft, lastSpeedFallbackId: fallback.eventId };
  const selection = draft.modelSelection;
  // 旧回退快照重复送达时不能再覆盖手动改选，且只替换仍匹配被拒绝请求的速度。
  if (
    selection?.providerId !== fallback.providerId ||
    selection.modelId !== fallback.modelId ||
    selection.options?.speed !== fallback.from
  )
    return next;
  return {
    ...next,
    modelSelection: { ...selection, options: { ...selection.options, speed: fallback.to } },
  };
}
