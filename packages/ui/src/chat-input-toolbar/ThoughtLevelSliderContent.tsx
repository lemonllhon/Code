import {
  useCallback,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { BrainIcon, SparklesIcon } from "lucide-react";
import {
  testId,
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  type LCodeConfigOption,
  type LCodeProvider,
} from "@lcode/shared";
import { Slider } from "@/components/controls/Slider.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import { getThoughtLevelLabel } from "./thoughtLevelOptions.js";
import {
  buildThoughtLevelPanelStyle,
  EMBEDDED_THUMB_SIZE,
  resolveThoughtLevelPresentation,
  THUMB_SIZE,
  type ThoughtLevelPresentation,
} from "./thoughtLevelPresentation.js";
import { RollingToolbarLabel } from "./RollingToolbarLabel.js";
import "./thoughtLevelSlider.css";

export {
  buildThoughtLevelPanelStyle,
  resolveThoughtLevelPresentation,
  type ThoughtLevelPresentation,
};

// 独立网格与哈希打散空格、亮度及尺寸，避免原先两个线性取模形成斜线。
const PARTICLES = Array.from({ length: 44 * 6 }, (_, index) => {
  const hash = (Math.imul(index + 1, 1597334677) ^ Math.imul(index + 11, 3812015801)) >>> 0;
  const size = hash % 5 === 0 ? 4 : 3;
  return {
    visible: hash % 100 < 72,
    tone: hash % 3,
    style: {
      left: `${(((index % 44) + 0.5) / 44) * 100}%`,
      top: `${((Math.floor(index / 44) + 0.5) / 6) * 100}%`,
      width: `${size}px`,
      height: `${size}px`,
      opacity: 0.3 + (hash % 65) / 100,
    },
  };
}).filter((particle) => particle.visible);

const EMBEDDED_SLIDER_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export interface ThoughtLevelSliderContentProps {
  option: LCodeConfigOption;
  provider?: LCodeProvider;
  currentLabel?: string;
  intl: IntlInstance;
  disabled?: boolean;
  onValueChange: (value: string) => void;
  /** 嵌入 DropdownMenuContent 时自带隔离外壳、紧凑尺寸、静态单档分支与键盘/指针冒泡防护。 */
  embedded?: boolean;
}

export function ThoughtLevelSliderContent({
  option,
  provider,
  currentLabel: currentLabelOverride,
  intl,
  disabled,
  onValueChange,
  embedded = false,
}: ThoughtLevelSliderContentProps) {
  const presentation = resolveThoughtLevelPresentation(option, intl, provider);
  const { entries, selectedEntryIndex, isFixedThoughtLevel, reserveLabels, strength } =
    presentation;
  const currentLabel = currentLabelOverride ?? presentation.currentLabel;
  const maxIndex = Math.max(1, entries.length - 1);
  const title = intl.formatMessage({ id: "chat.toolbar.thoughtLevel.tooltip" });
  const thumbSize = embedded ? EMBEDDED_THUMB_SIZE : THUMB_SIZE;
  const sliderHeight = thumbSize + (embedded ? 6 : 8);
  const interactionRef = useRef({ option, disabled, onValueChange });
  interactionRef.current = { option, disabled, onValueChange };

  const selectIndex = useCallback((nextIndex: number) => {
    // Mantine useMove 的窗口监听会在同次拖动中保留起始回调；读取最新受控投影，
    // 避免重复提交末档，也避免拖回起始档时被旧 currentValue 错判为无变化。
    const { option, disabled, onValueChange } = interactionRef.current;
    const entry = option.options?.[nextIndex];
    // 索引仅是目录投影；不允许越界值或重复同档写入 Composer 的模型意图。
    if (!disabled && entry && entry.value !== option.currentValue) onValueChange(entry.value);
  }, []);

  const handleEmbeddedKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (EMBEDDED_SLIDER_KEYS.has(event.key)) {
      // 阻止 Radix DropdownMenu 抢走滑块方向键与 Home/End，Escape 仍放行关闭浮层。
      event.stopPropagation();
      return;
    }
    if (
      (event.key === "Enter" || event.key === " ") &&
      (event.target as HTMLElement | null)?.closest('[role="slider"], button')
    ) {
      event.stopPropagation();
    }
  }, []);

  const handleEmbeddedPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    // 指针停留在嵌入式滑块区域时不冒泡到菜单项，避免 hover 抢夺滑块焦点。
    event.stopPropagation();
  }, []);

  if (entries.length === 0) {
    return null;
  }

  const headerTextClass = embedded ? "text-ui-sm" : "text-ui-base";
  const headerRow = (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
      <span className={cn(headerTextClass, "text-foreground-subtle")}>{title}</span>
      <span
        className={cn("min-w-0 max-w-full font-medium text-foreground", headerTextClass)}
        data-thought-level-current-label
      >
        <RollingToolbarLabel
          label={currentLabel}
          className="max-w-full justify-items-end"
          reserveLabels={reserveLabels}
        />
      </span>
    </div>
  );

  if (embedded && isFixedThoughtLevel) {
    return (
      <div
        className="thought-level-panel flex flex-col gap-1 px-2 py-1.5"
        aria-label={title}
        data-embedded="true"
        data-testid="chat-thought-level-slider-panel"
        data-thought-level-fixed="true"
        data-energy={strength > 0 ? "active" : "off"}
        data-peak="false"
        style={buildThoughtLevelPanelStyle(presentation, EMBEDDED_THUMB_SIZE)}
        onPointerMove={handleEmbeddedPointerMove}
      >
        {headerRow}
      </div>
    );
  }

  const brainIconClass = embedded ? "size-3.5" : "size-5";
  const sliderBody = (
    <>
      {headerRow}
      {!embedded ? (
        <div className="flex justify-between gap-3 text-ui-xs text-foreground-subtle">
          <span>{intl.formatMessage({ id: "chat.toolbar.thoughtLevel.faster" })}</span>
          <span className="text-right">
            {intl.formatMessage({ id: "chat.toolbar.thoughtLevel.deeper" })}
          </span>
        </div>
      ) : null}
      <div className="relative">
        {entries.length > 1 ? (
          <Slider
            key={JSON.stringify(entries.map((entry) => entry.value))}
            value={Math.max(0, selectedEntryIndex)}
            min={0}
            max={entries.length - 1}
            step={1}
            onChange={selectIndex}
            disabled={disabled}
            aria-label={title}
            thumbValueText={currentLabel}
            thumbProps={{ "aria-invalid": selectedEntryIndex < 0 ? true : undefined }}
            thumbChildren={
              // 最高档的 SVG 缩放/滤镜与动画 AVIF 在 Windows 实机出现闪烁；将动效收敛到局部 HTML 层。
              <span
                className={cn(
                  "thought-level-brain inline-flex items-center justify-center",
                  brainIconClass,
                )}
                aria-hidden="true"
              >
                <BrainIcon className={brainIconClass} />
              </span>
            }
            thumbSize={thumbSize}
            size={thumbSize / 2}
            style={{ width: "100%", height: sliderHeight }}
            classNames={{
              root: "thought-level-root",
              track: "thought-level-track",
              bar: "thought-level-bar",
              thumb: "thought-level-thumb",
            }}
            styles={{
              bar: {
                background:
                  "linear-gradient(90deg, color-mix(in srgb, var(--color-brand) 8%, var(--color-surface)), color-mix(in srgb, var(--color-brand) 38%, var(--color-surface)))",
                opacity: strength > 0 ? 1 : 0,
              },
              thumb: {
                backgroundColor: "var(--color-popover)",
                borderColor: "var(--color-popover-border)",
                color: strength > 0 ? "var(--color-brand)" : "var(--color-foreground-subtle)",
              },
            }}
          />
        ) : null}
        <div className="thought-level-energy" aria-hidden="true">
          <div className="thought-level-energy-fill">
            <div className="thought-level-pixel-belt">
              {[0, 1].map((copy) => (
                <div key={copy} className="thought-level-pixel-field">
                  {PARTICLES.map(({ style, tone }, particle) => (
                    <span
                      key={particle}
                      className="thought-level-particle"
                      data-tone={tone}
                      style={style}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="thought-level-ticks" aria-hidden="true">
          {entries.map((entry, entryIndex) => (
            <span
              key={entry.value}
              data-selected={entryIndex === selectedEntryIndex}
              style={{ left: `${(entryIndex / maxIndex) * 100}%` }}
            />
          ))}
        </div>
      </div>
      {/* 多档由滑块选档，不重复显示文字按钮；单档失效值仍需明确选择入口。 */}
      {entries.length === 1 ? (
        <div className="flex flex-wrap gap-0.5">
          {entries.map((entry, entryIndex) => (
            <Button
              key={entry.value}
              variant="ghost"
              size="xs"
              disabled={disabled}
              aria-pressed={entryIndex === selectedEntryIndex}
              className="thought-level-option h-auto min-h-9 whitespace-normal rounded-md px-1.5 py-1 text-ui-xs leading-relaxed text-foreground-subtle aria-pressed:bg-accent aria-pressed:text-foreground"
              data-testid={testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, entry.value)}
              onClick={() => selectIndex(entryIndex)}
            >
              {getThoughtLevelLabel(intl, provider, option, entry)}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );

  if (!embedded) {
    return sliderBody;
  }

  return (
    <div
      className="thought-level-panel flex flex-col gap-1 px-2 py-1.5"
      aria-label={title}
      data-embedded="true"
      data-testid="chat-thought-level-slider-panel"
      data-energy={strength > 0 ? "active" : "off"}
      data-peak={strength === 1 ? "true" : "false"}
      style={buildThoughtLevelPanelStyle(presentation, EMBEDDED_THUMB_SIZE)}
      onKeyDown={handleEmbeddedKeyDown}
      onPointerMove={handleEmbeddedPointerMove}
    >
      {sliderBody}
    </div>
  );
}

/** 嵌入在合一模型触发器内部的思考档位徽标，沿用既有定宽预留与最高档强调样式。 */
export function ThoughtLevelTriggerBadge({
  option,
  provider,
  intl,
}: {
  option: LCodeConfigOption;
  provider?: LCodeProvider;
  intl: IntlInstance;
}) {
  const { entries, currentLabel, reserveLabels, isFixedThoughtLevel, isPeakThought } =
    resolveThoughtLevelPresentation(option, intl, provider);
  if (option.type !== "select" || entries.length === 0) return null;
  const ThoughtIcon = isPeakThought ? SparklesIcon : BrainIcon;
  return (
    <>
      <span
        className="mx-0.5 hidden h-3 w-px shrink-0 bg-border @sm/composer:inline-block group-data-[composer-model-icon=true]/toolbar:hidden"
        aria-hidden="true"
      />
      <span
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
        data-composer-control="thought"
        data-thought-peak={isPeakThought ? "true" : "false"}
        data-thought-level-fixed={isFixedThoughtLevel ? "true" : undefined}
        data-testid={TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER}
      >
        <ThoughtIcon className="pointer-events-none size-3.5 shrink-0 text-current" />
        <span className="hidden min-w-0 whitespace-nowrap @sm/composer:inline-flex group-data-[composer-model-icon=true]/toolbar:hidden">
          <RollingToolbarLabel label={currentLabel} reserveLabels={reserveLabels} />
        </span>
      </span>
    </>
  );
}
