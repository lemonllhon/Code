import { useEffect, useRef } from "react";
import { PawPrint } from "lucide-react";
import { useOwnerDocument } from "@/components/ui/owner-document.js";
import { usePetImage } from "@/features/pet-market/hooks/usePetMarket.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  getWindowVisualActivity,
  subscribeWindowVisualActivity,
} from "@/shared/lib/windowVisualActivity.js";
import {
  getNextPetSpriteFrameIndex,
  getPetSpriteFrameDurationMs,
  getPetSpriteFrameTransform,
  petActions,
  type PetAction,
} from "./petSpriteFrames.js";
import "./petSprite.css";

export { petActions, type PetAction };
export type PetExpression = "idle" | "running" | "needsInput" | "ready" | "error" | "offline";
export type PetSpriteSteppingMode = "css" | "discrete";
const expressions: Record<PetExpression, PetAction> = {
  idle: "idle",
  running: "running",
  needsInput: "waiting",
  ready: "review",
  error: "failed",
  offline: "idle",
};
export function PetSprite({
  id,
  installed = false,
  expression = "idle",
  size = 72,
  animated = false,
  steppingMode = "css",
  action,
}: {
  id: string;
  installed?: boolean;
  expression?: PetExpression;
  size?: number;
  animated?: boolean;
  steppingMode?: PetSpriteSteppingMode;
  action?: PetAction;
}) {
  const { media, failed } = usePetImage(id, installed);
  return (
    <PetSpriteFrame
      id={id}
      media={media}
      failed={failed}
      expression={expression}
      size={size}
      animated={animated}
      steppingMode={steppingMode}
      action={action}
    />
  );
}
export function PetSpriteFrame({
  id,
  media,
  failed = false,
  expression = "idle",
  size = 72,
  animated = false,
  steppingMode = "css",
  action,
}: {
  id: string;
  media: ReturnType<typeof usePetImage>["media"];
  failed?: boolean;
  expression?: PetExpression;
  size?: number;
  animated?: boolean;
  steppingMode?: PetSpriteSteppingMode;
  action?: PetAction;
}) {
  const { intl } = useLCodeIntl();
  const ownerDoc = useOwnerDocument() ?? (typeof document !== "undefined" ? document : undefined);
  const spriteRef = useRef<HTMLSpanElement>(null);
  const currentAction = action ?? expressions[expression];
  const discrete = animated && steppingMode === "discrete";
  const count = media?.image.version === 2 ? 11 : 9;
  const height = media ? (size * (media.image.height / count)) / (media.image.width / 8) : size;

  useEffect(() => {
    const element = spriteRef.current;
    if (!discrete || !media || !element) {
      if (element) element.style.transform = "";
      return;
    }
    // 根因：透明置顶桌宠窗口使用 CSS steps(1, end) infinite 会在 240Hz 屏上每秒唤醒合成器 240 次。
    // 改由定时器仅在真实帧边界更新 translate3d（待机 < 1 次/秒），帧间零 VSync 唤醒且不触发 React 重渲染。
    let frameIndex = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const view = ownerDoc?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
    const motion =
      typeof view?.matchMedia === "function"
        ? view.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    // 独立透明置顶桌宠窗口本身常驻无焦点，仅随 document.hidden 暂停；
    // 主窗口内嵌桌宠在窗口失焦或隐藏时均暂停离散帧定时器。
    const isDesktopPetSurface = ownerDoc?.documentElement?.dataset.lcodeSurface === "desktop-pet";
    const isPaused = () => {
      if (motion?.matches) return true;
      if (isDesktopPetSurface) return Boolean(ownerDoc?.hidden);
      return !getWindowVisualActivity(ownerDoc).active;
    };
    const applyFrame = (index: number) => {
      element.style.transform = getPetSpriteFrameTransform(index);
    };
    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      clearTimer();
      if (isPaused()) return;
      const delay = getPetSpriteFrameDurationMs(currentAction, frameIndex);
      timer = setTimeout(() => {
        timer = null;
        if (isPaused()) return;
        frameIndex = getNextPetSpriteFrameIndex(currentAction, frameIndex);
        applyFrame(frameIndex);
        schedule();
      }, delay);
    };
    const sync = () => {
      if (isPaused()) {
        clearTimer();
        if (motion?.matches) {
          frameIndex = 0;
          applyFrame(0);
        }
        return;
      }
      applyFrame(frameIndex);
      schedule();
    };
    applyFrame(0);
    schedule();
    const unsubscribeActivity = isDesktopPetSurface
      ? undefined
      : subscribeWindowVisualActivity(ownerDoc, view, sync);
    if (isDesktopPetSurface) {
      ownerDoc?.addEventListener("visibilitychange", sync);
    }
    motion?.addEventListener("change", sync);
    return () => {
      clearTimer();
      unsubscribeActivity?.();
      if (isDesktopPetSurface) {
        ownerDoc?.removeEventListener("visibilitychange", sync);
      }
      motion?.removeEventListener("change", sync);
    };
  }, [discrete, media, currentAction, ownerDoc]);

  return (
    <span
      aria-hidden="true"
      data-testid="pet-sprite"
      data-pet-id={id}
      data-expression={expression}
      data-action={currentAction}
      title={intl.formatMessage({ id: `petMarket.action.${currentAction}` })}
      data-media={media ? "ready" : failed ? "error" : "loading"}
      className="inline-block shrink-0 overflow-hidden"
      style={{ width: size, height }}
    >
      {media ? (
        <span
          ref={spriteRef}
          className="pet-market-sprite block"
          data-animated={animated ? (discrete ? "discrete" : "true") : "false"}
          style={{
            width: "800%",
            height: "100%",
            backgroundImage: `url("${media.url}")`,
            backgroundSize: `100% ${count * 100}%`,
            backgroundPositionY: `${(petActions.indexOf(currentAction) / (count - 1)) * 100}%`,
          }}
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center rounded-lg bg-surface text-foreground-subtlest">
          <PawPrint className="size-7" />
        </span>
      )}
    </span>
  );
}
