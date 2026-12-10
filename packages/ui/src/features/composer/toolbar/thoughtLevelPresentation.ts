import type { CSSProperties } from "react";
import type { LCodeConfigOption, LCodeProvider } from "@lcode/shared";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import { getThoughtLevelLabel, isNoThoughtLevel } from "./thoughtLevelOptions.js";

export const THUMB_SIZE = 36;
export const EMBEDDED_THUMB_SIZE = 24;

export interface ThoughtLevelPresentation {
  entries: NonNullable<LCodeConfigOption["options"]>;
  selectedEntryIndex: number;
  currentValueIsValid: boolean;
  currentIndex: number;
  currentEntry: NonNullable<LCodeConfigOption["options"]>[number] | undefined;
  isFixedThoughtLevel: boolean;
  currentLabel: string;
  reserveLabels: string[];
  thinkingEntries: NonNullable<LCodeConfigOption["options"]>;
  activeDotCount: number;
  dotCount: number;
  progressPercent: number;
  strength: number;
  progress: number;
  isPeakThought: boolean;
}

export function resolveThoughtLevelPresentation(
  option: LCodeConfigOption,
  intl: IntlInstance,
  provider?: LCodeProvider,
  options?: { showInvalidCurrentValue?: boolean },
): ThoughtLevelPresentation {
  const entries = option.type === "select" ? (option.options ?? []) : [];
  const selectedEntryIndex = entries.findIndex((entry) => entry.value === option.currentValue);
  const currentValueIsValid = selectedEntryIndex >= 0;
  const shouldShowInvalidCurrentValue =
    Boolean(options?.showInvalidCurrentValue) &&
    !currentValueIsValid &&
    Boolean(String(option.currentValue ?? "").trim());
  const currentIndex = Math.max(0, selectedEntryIndex);
  const currentEntry = entries[currentIndex] ?? entries[0];
  const isFixedThoughtLevel = entries.length === 1 && currentValueIsValid;
  const currentLabel = shouldShowInvalidCurrentValue
    ? String(option.currentValue)
    : currentValueIsValid && currentEntry
      ? getThoughtLevelLabel(intl, provider, option, currentEntry)
      : intl.formatMessage({ id: "chat.toolbar.thoughtLevel.placeholder" });
  const reserveLabels = entries.map((entry) => getThoughtLevelLabel(intl, provider, option, entry));
  // 配置顺序不再经过名称排序，关闭项可能位于任意位置；只计算当前项之前的非关闭项。
  // 未选／失效及关闭值始终为零进度，不能把缺失选择投影成首档。
  const thinkingEntries = entries.filter((entry) => !isNoThoughtLevel(entry));
  const activeDotCount =
    !currentValueIsValid || !currentEntry || isNoThoughtLevel(currentEntry)
      ? 0
      : thinkingEntries.indexOf(currentEntry) + 1;
  const dotCount = Math.max(1, thinkingEntries.length);
  const progressPercent = (activeDotCount / dotCount) * 100;
  const maxIndex = Math.max(1, entries.length - 1);
  const strength =
    currentValueIsValid && currentEntry && !isNoThoughtLevel(currentEntry)
      ? activeDotCount / thinkingEntries.length
      : 0;
  const progress = strength > 0 ? (Math.max(0, selectedEntryIndex) / maxIndex) * 100 : 0;
  const isPeakThought =
    currentValueIsValid && thinkingEntries.length > 1 && activeDotCount === dotCount;

  return {
    entries,
    selectedEntryIndex,
    currentValueIsValid,
    currentIndex,
    currentEntry,
    isFixedThoughtLevel,
    currentLabel,
    reserveLabels,
    thinkingEntries,
    activeDotCount,
    dotCount,
    progressPercent,
    strength,
    progress,
    isPeakThought,
  };
}

export function buildThoughtLevelPanelStyle(
  presentation: Pick<ThoughtLevelPresentation, "progress" | "strength">,
  thumbSize = THUMB_SIZE,
): CSSProperties {
  return {
    "--thought-level-progress": `${presentation.progress}%`,
    "--thought-level-size": `${thumbSize}px`,
    "--thought-level-pixel-opacity": Math.max(0, (presentation.strength - 0.2) / 0.8),
    "--thought-level-flow-duration": `${5 - presentation.strength * 3.2}s`,
  } as CSSProperties;
}
