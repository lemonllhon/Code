import { memo, useEffect, useRef, type CSSProperties } from "react";
import {
  getWindowVisualActivity,
  subscribeWindowVisualActivity,
} from "@/lib/windowVisualActivity.js";
import "./composerModelEmphasis.css";

export type ComposerThoughtTier = "off" | "low" | "medium" | "high" | "peak";

export interface ComposerModelEmphasisState {
  strength: number;
  tier: ComposerThoughtTier;
}

export function normalizeComposerModelEmphasis(
  value: number | ComposerModelEmphasisState | undefined,
): ComposerModelEmphasisState {
  if (typeof value === "object" && value !== null) return value;
  const strength = typeof value === "number" && Number.isFinite(value) ? value : 0;
  if (strength <= 0) return { strength: 0, tier: "off" };
  if (strength >= 0.99) return { strength, tier: "peak" };
  if (strength >= 0.7) return { strength, tier: "high" };
  if (strength >= 0.45) return { strength, tier: "medium" };
  return { strength, tier: "low" };
}

export function resolveActiveComposerEmphasis(
  value: number | ComposerModelEmphasisState | undefined,
  disabled?: boolean,
  submitting?: boolean,
): ComposerModelEmphasisState & { active: boolean; style: CSSProperties } {
  const normalized = normalizeComposerModelEmphasis(value);
  const active = normalized.strength > 0 && !disabled && !submitting;
  const strength = active ? normalized.strength : 0;
  return {
    active,
    strength,
    tier: active ? normalized.tier : "off",
    style: { "--composer-model-strength": strength } as CSSProperties,
  };
}

// 固定相位让重渲染保持同一片火花；窄屏保留的前 16 颗仍覆盖整个输入框。
const SPARKS = [
  [7, 2.5, 5.8, -2.1, 9],
  [64, 1.8, 6.7, -4.8, -14],
  [32, 3, 4.9, -1.4, 12],
  [89, 2, 7.1, -5.6, -10],
  [18, 1.5, 6.1, -4.2, -6],
  [75, 3.2, 5.3, -0.9, 14],
  [46, 2.2, 7.4, -3.6, -12],
  [96, 1.6, 5.6, -2.8, -8],
  [4, 1.8, 6.4, -5.1, 11],
  [57, 2.8, 4.7, -1.9, -9],
  [26, 1.7, 7.2, -6.2, 13],
  [83, 2.6, 5.9, -3.3, -15],
  [39, 2, 6.8, -0.6, 8],
  [69, 1.5, 5.1, -3.9, -7],
  [12, 2.7, 6.3, -1.1, 16],
  [92, 2.1, 5.4, -4.4, -13],
  [52, 1.6, 7, -2.5, 10],
  [22, 2.3, 5.7, -4.9, -11],
  [80, 1.8, 6.6, -1.7, 7],
  [43, 2.9, 4.8, -3.1, -14],
  [60, 1.4, 7.3, -5.8, 12],
  [9, 2, 6.2, -3.7, -5],
  [35, 1.9, 5.5, -0.4, 15],
  [72, 2.4, 6.9, -5.3, -9],
].map(([x, size, duration, delay, drift]) => {
  // 根因：在 @keyframes 的 transform 内引用 CSS 变量会让 Chromium 退化为主线程每帧重算样式（高刷屏下 360Hz）。
  // 将水平漂移改为静态旋转轨迹角，使 @keyframes composer-spark-rise 仅含静态 transform/opacity，完全走 GPU 合成器线程。
  const angle = Math.round(Math.atan2(drift!, 96) * (180 / Math.PI) * 10) / 10;
  return {
    left: `${x}%`,
    width: size! * 1.38,
    height: size! * 1.38,
    animationDuration: `${duration}s`,
    animationDelay: `${delay}s`,
    rotate: `${angle}deg`,
  };
}) satisfies CSSProperties[];

function resolveSparkShape(tier: ComposerThoughtTier, index: number): "dot" | "diamond" | "star" {
  if (tier === "peak") return index % 2 === 0 ? "star" : index % 3 === 0 ? "diamond" : "dot";
  if (tier === "high") return index % 3 === 0 ? "diamond" : "dot";
  return "dot";
}

/** 装饰层只观察原生输入，不读取正文或参与 Composer 草稿写入。 */
export const ComposerModelSparks = memo(function ComposerModelSparks({
  intensity,
  tier = "low",
}: {
  intensity: number;
  tier?: ComposerThoughtTier;
}) {
  const rootRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const shell = root?.parentElement;
    if (!root || !shell) return;
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
    const baseRate = 0.55 + intensity;
    let animations: Animation[] = [];
    let frame: number | undefined;
    let lastInput = 0;
    const applyBoost = (boost: number) => {
      root.style.setProperty("--composer-spark-boost", String(boost));
      // 根因：空闲态常驻 filter: brightness(1) 会阻止容器跳过滤镜合成 pass；仅在输入激发期挂载 filter。
      if (boost > 0) root.dataset.boosting = "true";
      else delete root.dataset.boosting;
      for (const animation of animations) animation.updatePlaybackRate(baseRate * (1 + boost * 2));
    };
    const refreshAnimations = () => {
      animations = root
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation instanceof CSSAnimation && animation.animationName === "composer-spark-rise",
        );
    };
    const reset = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      refreshAnimations();
      applyBoost(0);
    };
    const animateInput = (now: number) => {
      const remaining = Math.max(0, 1 - Math.max(0, now - lastInput - 100) / 650);
      applyBoost(remaining * remaining);
      frame = remaining > 0 ? requestAnimationFrame(animateInput) : undefined;
    };
    const onInput = (event: Event) => {
      if (
        reducedMotion.matches ||
        !getWindowVisualActivity(document).active ||
        !(event.target instanceof Element) ||
        !event.target.closest('[contenteditable="true"]')
      )
        return;
      // 只短暂增亮难以感知；保持同一组粒子的相位，直接提高播放速率并放大、增强光晕。
      lastInput = performance.now();
      if (frame === undefined) refreshAnimations();
      applyBoost(1);
      if (frame === undefined) frame = requestAnimationFrame(animateInput);
    };
    const unsubscribeActivity = subscribeWindowVisualActivity(document, window, (state) => {
      // 键入 750ms 激发衰减期内若立刻切换窗口或最小化，立即取消 rAF 并复位滤镜。
      if (!state.active) reset();
    });
    reset();
    // Lexical 会阻止 input 冒泡，首字符受控插入也可能没有 input；捕获 beforeinput 才覆盖完整键入。
    shell.addEventListener("beforeinput", onInput, true);
    // 粘贴由 Lexical 阻止默认插入，不一定再派发 beforeinput；只观察事件，不读取剪贴板。
    shell.addEventListener("paste", onInput, true);
    reducedMotion.addEventListener("change", reset);
    return () => {
      reset();
      unsubscribeActivity();
      shell.removeEventListener("beforeinput", onInput, true);
      shell.removeEventListener("paste", onInput, true);
      reducedMotion.removeEventListener("change", reset);
    };
  }, [intensity]);

  // 去掉围绕输入框外圈的旋转流光边框，保留并温和增强内部极光底晕、底边扫光与星屑粒子。
  const showAurora = tier === "high" || tier === "peak";
  const showSheen = tier === "medium" || tier === "high" || tier === "peak";

  return (
    <>
      {showAurora || showSheen ? (
        <span className="composer-thought-aura" data-thought-tier={tier} aria-hidden="true">
          {showAurora ? <span className="composer-thought-aurora" /> : null}
          {showSheen ? <span className="composer-thought-sheen" /> : null}
        </span>
      ) : null}
      <span
        ref={rootRef}
        className="composer-model-sparks"
        data-thought-tier={tier}
        aria-hidden="true"
      >
        {SPARKS.map((style, index) => (
          <i
            key={index}
            className="composer-model-spark"
            style={style}
            data-shape={resolveSparkShape(tier, index)}
            data-accent={tier === "peak" && index % 3 === 0 ? "true" : undefined}
            data-active={index < Math.round(8 + intensity * 16)}
          />
        ))}
      </span>
    </>
  );
});
