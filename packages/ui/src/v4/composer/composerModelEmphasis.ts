import type { ModelSelection } from "@lcode/shared";
import type { ModelSelectionView } from "@lcode/services";
import { isNoThoughtLevel } from "../../chat-input-toolbar/thoughtLevelValues.js";
import type {
  ComposerModelEmphasisState,
  ComposerThoughtTier,
} from "../../prompt-editor/ComposerModelSparks.js";

export type { ComposerModelEmphasisState, ComposerThoughtTier };

const OFF_EMPHASIS: ComposerModelEmphasisState = { strength: 0, tier: "off" };
const LOW_EMPHASIS: ComposerModelEmphasisState = { strength: 0.28, tier: "low" };
const BINARY_ON_EMPHASIS: ComposerModelEmphasisState = { strength: 0.56, tier: "medium" };

/** 只读当前草稿与同目标目录；将思考档位纯投影为 5 档语义特效层级，不改写草稿。 */
export function resolveComposerModelEmphasisState(
  selection: ModelSelection | null | undefined,
  view: ModelSelectionView | null,
): ComposerModelEmphasisState {
  if (!selection || !view) return OFF_EMPHASIS;
  const provider = view.providers.find((entry) => entry.providerId === selection.providerId);
  if (!provider) return OFF_EMPHASIS;
  const model = provider.models.find((entry) => entry.modelId === selection.modelId);
  if (!model || model.config.enabled === false) return OFF_EMPHASIS;

  const levels = model.config.optionSpecs.reasoningLevel?.values ?? [];
  const current = selection.options?.reasoningLevel?.trim() ?? "";
  // 显式关闭思考时彻底静默输入框特效，与开启/高档形成立即可辨的反差并实现零空闲功耗。
  if (current && isNoThoughtLevel({ value: current })) return OFF_EMPHASIS;

  const thinkingLevels = levels.filter((value) => !isNoThoughtLevel({ value }));
  const hasOffLevel = thinkingLevels.length < levels.length;
  const thinkingIndex = thinkingLevels.indexOf(current);
  // 二档开关模型（如 disabled / enabled）开启态抬升至 medium，避免与低档/无配置塌成同一弱效果。
  if (thinkingLevels.length === 1 && hasOffLevel && thinkingIndex === 0) {
    return BINARY_ON_EMPHASIS;
  }
  if (thinkingIndex < 0 || thinkingLevels.length < 2) return LOW_EMPHASIS;

  const ratio = thinkingIndex / (thinkingLevels.length - 1);
  const strength = 0.28 + 0.72 * ratio;
  const tier: ComposerThoughtTier =
    ratio >= 1 ? "peak" : ratio >= 0.65 ? "high" : ratio >= 0.3 ? "medium" : "low";
  return { strength, tier };
}

/** 兼容仅消费数值强度的调用方。 */
export function resolveComposerModelEmphasis(
  selection: ModelSelection | null | undefined,
  view: ModelSelectionView | null,
): number {
  return resolveComposerModelEmphasisState(selection, view).strength;
}
