import { useLayoutEffect, useState, type RefObject } from "react";

const HEADER_FIT_EPSILON_PX = 1;

export interface CardHeaderFitInput {
  buttonContentWidth: number;
  iconWidth: number;
  chevronWidth: number;
  durationWidth: number;
  gapPx: number;
  labelFullWidth: number;
  stepsFullWidth: number;
  categoriesFullWidth: number;
  metaGapPx?: number;
}

export interface CardHeaderFitState {
  hideTitle: boolean;
  hideSteps: boolean;
  hideCategories: boolean;
  hideDuration: boolean;
}

const DEFAULT_CARD_HEADER_FIT: CardHeaderFitState = {
  hideTitle: false,
  hideSteps: false,
  hideCategories: false,
  hideDuration: false,
};

/**
 * 纯函数裁决执行卡单行顶栏的可见项：
 * 1. 始终保留状态图标与展开箭头；
 * 2. 极窄态（如 320px/390px 选中长「时刻」）连用时胶囊也无法完整放下时，用时一并以 sr-only 隐藏防溢出；
 * 3. 标题必须完整放得下才显示，否则视觉隐藏（sr-only，仅保留状态图标，不出现「正在…」截断残字）；
 * 4. 步数与分类胶囊仅在完整放得下时显示，避免被半截裁切或溢出撞击右侧控件。
 */
export function resolveCardHeaderFit(input: CardHeaderFitInput): CardHeaderFitState {
  if (
    !Number.isFinite(input.buttonContentWidth) ||
    input.buttonContentWidth <= 0 ||
    !Number.isFinite(input.labelFullWidth) ||
    input.labelFullWidth <= 0
  ) {
    return DEFAULT_CARD_HEADER_FIT;
  }

  const gap = Math.max(0, Number.isFinite(input.gapPx) ? input.gapPx : 0);
  const metaGap = Math.max(0, Number.isFinite(input.metaGapPx) ? input.metaGapPx! : gap);
  const iconWidth = Math.max(0, Number.isFinite(input.iconWidth) ? input.iconWidth : 0);
  const chevronWidth = Math.max(0, Number.isFinite(input.chevronWidth) ? input.chevronWidth : 0);
  const durationWidth = Math.max(0, Number.isFinite(input.durationWidth) ? input.durationWidth : 0);
  const hasDuration = durationWidth > 0;

  // 图标 + 用时 + 箭头：若连用时胶囊也放不下（如窄屏选中长「时刻」），隐藏用时与标题杜绝溢出。
  if (
    hasDuration &&
    iconWidth + durationWidth + chevronWidth + gap * 2 >
      input.buttonContentWidth + HEADER_FIT_EPSILON_PX
  ) {
    return { hideTitle: true, hideSteps: true, hideCategories: true, hideDuration: true };
  }

  const fixedBase = iconWidth + chevronWidth + durationWidth;

  // 图标 + 标题 + [用时] + 箭头
  const minWidthWithTitle = fixedBase + input.labelFullWidth + gap * (hasDuration ? 3 : 2);
  if (minWidthWithTitle > input.buttonContentWidth + HEADER_FIT_EPSILON_PX) {
    return { hideTitle: true, hideSteps: true, hideCategories: true, hideDuration: false };
  }

  const stepsWidth = Math.max(0, Number.isFinite(input.stepsFullWidth) ? input.stepsFullWidth : 0);
  const categoriesWidth = Math.max(
    0,
    Number.isFinite(input.categoriesFullWidth) ? input.categoriesFullWidth : 0,
  );

  // 中段胶囊与标题/右侧之间占 1 个额外主间距（位于标题之后、右侧之前）。
  let usedWidth = minWidthWithTitle;
  let hideSteps = false;
  let hasVisibleMeta = false;
  if (stepsWidth > 0) {
    const nextWidth = usedWidth + gap + stepsWidth;
    if (nextWidth <= input.buttonContentWidth + HEADER_FIT_EPSILON_PX) {
      usedWidth = nextWidth;
      hasVisibleMeta = true;
    } else {
      hideSteps = true;
    }
  }

  let hideCategories = false;
  if (categoriesWidth > 0) {
    if (hideSteps) {
      hideCategories = true;
    } else {
      const nextWidth = usedWidth + (hasVisibleMeta ? metaGap : gap) + categoriesWidth;
      if (nextWidth > input.buttonContentWidth + HEADER_FIT_EPSILON_PX) {
        hideCategories = true;
      }
    }
  }

  return { hideTitle: false, hideSteps, hideCategories, hideDuration: false };
}

function measureNaturalWidth(element: HTMLElement | null): number {
  if (!element) return 0;
  // display: none 时 offsetWidth 与 scrollWidth 均为 0，自然忽略对应断点未启用的胶囊。
  const base = Math.max(element.offsetWidth, element.scrollWidth);
  if (base <= 0) return 0;
  const lastChild = element.lastElementChild as HTMLElement | null;
  const innerOverflow =
    lastChild && lastChild.clientWidth > 0
      ? Math.max(0, lastChild.scrollWidth - lastChild.clientWidth)
      : 0;
  return base + innerOverflow;
}

/**
 * 监听执行卡顶栏按钮与用时胶囊尺寸变化，无回环计算标题/步数/分类的整块显隐状态。
 * 隐藏节点保持 whitespace-nowrap 实测 scrollWidth，切回宽屏可立即还原，零 ResizeObserver 震荡。
 */
export function useCardHeaderFit(params: {
  enabled: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  labelRef: RefObject<HTMLSpanElement | null>;
  stepsRef: RefObject<HTMLSpanElement | null>;
  categoriesRef: RefObject<HTMLSpanElement | null>;
  durationRef: RefObject<HTMLSpanElement | null>;
  layoutKey: string;
}): CardHeaderFitState {
  const { enabled, buttonRef, labelRef, stepsRef, categoriesRef, durationRef, layoutKey } = params;
  const [fit, setFit] = useState<CardHeaderFitState>(DEFAULT_CARD_HEADER_FIT);

  useLayoutEffect(() => {
    if (!enabled) {
      setFit((current) =>
        current.hideTitle || current.hideSteps || current.hideCategories || current.hideDuration
          ? DEFAULT_CARD_HEADER_FIT
          : current,
      );
      return;
    }
    const button = buttonRef.current;
    if (!button) return;

    const measure = () => {
      const style = window.getComputedStyle(button);
      const padLeft = Number.parseFloat(style.paddingLeft) || 0;
      const padRight = Number.parseFloat(style.paddingRight) || 0;
      const gapPx = Number.parseFloat(style.columnGap) || 0;
      const buttonContentWidth = button.clientWidth - padLeft - padRight;
      const firstIcon = button.firstElementChild;
      const lastChevron = button.lastElementChild;
      const iconWidth = firstIcon ? firstIcon.getBoundingClientRect().width : 16;
      const chevronWidth =
        lastChevron && lastChevron !== firstIcon ? lastChevron.getBoundingClientRect().width : 16;
      const stepsEl = stepsRef.current;
      const categoriesEl = categoriesRef.current;
      const metaParent = stepsEl?.parentElement ?? categoriesEl?.parentElement ?? null;
      const metaGapPx = metaParent
        ? Number.parseFloat(window.getComputedStyle(metaParent).columnGap) || 6
        : 6;

      const next = resolveCardHeaderFit({
        buttonContentWidth,
        iconWidth,
        chevronWidth,
        durationWidth: measureNaturalWidth(durationRef.current),
        gapPx,
        labelFullWidth: measureNaturalWidth(labelRef.current),
        stepsFullWidth: measureNaturalWidth(stepsEl),
        categoriesFullWidth: measureNaturalWidth(categoriesEl),
        metaGapPx,
      });

      setFit((current) =>
        current.hideTitle === next.hideTitle &&
        current.hideSteps === next.hideSteps &&
        current.hideCategories === next.hideCategories &&
        current.hideDuration === next.hideDuration
          ? current
          : next,
      );
    };

    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }

    const observer = new ResizeObserver(measure);
    observer.observe(button);
    if (durationRef.current) {
      observer.observe(durationRef.current);
    }
    return () => observer.disconnect();
  }, [enabled, buttonRef, labelRef, stepsRef, categoriesRef, durationRef, layoutKey]);

  return enabled ? fit : DEFAULT_CARD_HEADER_FIT;
}
