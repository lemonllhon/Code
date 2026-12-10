import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { DesktopPetWindowInteraction } from "@lcode/shared";
import type { PetAction } from "@/features/pet-market/PetSprite.js";
import { logger } from "@/shared/lib/logger.js";

/** 手势动作只属于本地呈现；位置由原窗口 owner 校验并提交。 */
export function useDesktopPetDrag(handle: DesktopPetWindowInteraction | undefined) {
  const current = useRef(handle);
  current.current = handle;
  const gesture = useRef<{
    pointer: number;
    capture: HTMLElement;
    x: number;
    y: number;
    winX: number;
    winY: number;
    lastX: number;
    moved: boolean;
  } | null>(null);
  const wanted = useRef<{ handle: DesktopPetWindowInteraction; x: number; y: number } | null>(null);
  const frame = useRef<number | null>(null),
    flight = useRef<object | null>(null),
    suppress = useRef(false);
  const [action, setAction] = useState<PetAction>(),
    [dragging, setDragging] = useState(false);
  const view = (handle?.document as Document | undefined)?.defaultView;
  const schedule = () => {
    if (frame.current !== null || flight.current || !view) return;
    frame.current = view.requestAnimationFrame(() => {
      frame.current = null;
      const next = wanted.current;
      wanted.current = null;
      if (!next || current.current !== next.handle) return;
      const token = {};
      flight.current = token;
      void next.handle
        .moveTo(next.x, next.y)
        .catch((error) => {
          if (current.current === next.handle) logger.warn("[desktop-pet] 移动失败", error);
        })
        .finally(() => {
          if (flight.current !== token) return;
          flight.current = null;
          if (current.current === next.handle && wanted.current) schedule();
        });
    });
  };
  useLayoutEffect(
    () => () => {
      if (frame.current !== null) view?.cancelAnimationFrame(frame.current);
      frame.current = null;
      flight.current = null;
      wanted.current = null;
      const active = gesture.current;
      gesture.current = null;
      // 旧项目的拖动或按下不能在换绑后以一次点击打开新项目。
      if (active) {
        suppress.current = true;
        if (active.capture.hasPointerCapture(active.pointer))
          active.capture.releasePointerCapture(active.pointer);
      }
      setAction(undefined);
      setDragging(false);
    },
    [handle, view],
  );
  const end = (event: PointerEvent<HTMLElement>) => {
    const active = gesture.current;
    if (!active || active.pointer !== event.pointerId) return;
    suppress.current = active.moved;
    gesture.current = null;
    setAction(undefined);
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (wanted.current) schedule();
  };
  return {
    action,
    dragging,
    suppressClick(keyboard: boolean) {
      const value = !keyboard && suppress.current;
      suppress.current = false;
      return value;
    },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (event.button !== 0 || !handle || !view) return;
        suppress.current = false;
        gesture.current = {
          pointer: event.pointerId,
          capture: event.currentTarget,
          x: event.screenX,
          y: event.screenY,
          winX: view.screenX,
          winY: view.screenY,
          lastX: event.screenX,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const active = gesture.current;
        if (!active || active.pointer !== event.pointerId || !handle) return;
        const dx = event.screenX - active.x,
          dy = event.screenY - active.y;
        if (!active.moved && Math.hypot(dx, dy) < 5) return;
        active.moved = true;
        setDragging(true);
        event.preventDefault();
        if (event.screenX !== active.lastX)
          setAction(event.screenX > active.lastX ? "runningRight" : "runningLeft");
        active.lastX = event.screenX;
        wanted.current = { handle, x: active.winX + dx, y: active.winY + dy };
        schedule();
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    },
  };
}
