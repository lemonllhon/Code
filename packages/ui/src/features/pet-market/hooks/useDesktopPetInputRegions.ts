import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopPetInputRegions, DesktopPetWindowInteraction } from "@lcode/shared";
import { createPetAlphaRegions } from "@/features/pet-market/petInputMask.js";
import { logger } from "@/shared/lib/logger.js";

type Rect = DesktopPetInputRegions["regions"][number];
type Masks = { idle: Rect[]; running: Rect[] };

/** 原生窗口的可交互几何只从当前 portal 派生；不轮询桌面，也不复制任务状态。 */
export function useDesktopPetInputRegions(
  handle: DesktopPetWindowInteraction | undefined,
  root: HTMLElement | null,
  dragging: boolean,
  running: boolean,
) {
  const latest = useRef({ dragging, running });
  latest.current = { dragging, running };
  const request = useRef<() => void>(() => {});
  const cache = useRef<{ url: string; masks: Masks } | undefined>(undefined);
  const [prepared, setPrepared] = useState<{
    handle: DesktopPetWindowInteraction;
    root: HTMLElement;
  }>();
  useLayoutEffect(() => request.current(), [dragging, running]);
  useLayoutEffect(() => {
    if (root) return;
    cache.current = undefined;
    setPrepared(undefined);
  }, [root]);
  useEffect(() => {
    const view = root?.ownerDocument.defaultView;
    if (!root || !view || !handle) return;
    let disposed = false,
      frame: number | null = null,
      firstQueued = false,
      confirmed = false,
      flight = false;
    let pending: DesktopPetInputRegions | undefined,
      signature = "";
    let pointer: { x: number; y: number } | undefined;
    let source = "",
      masks: Masks | undefined;
    const send = () => {
      if (disposed || flight || !pending) return;
      const input = pending;
      pending = undefined;
      flight = true;
      void handle
        .setInputRegions(input)
        .then(() => {
          if (!disposed && !confirmed) {
            confirmed = true;
            setPrepared((previous) =>
              previous?.handle === handle && previous.root === root ? previous : { handle, root },
            );
          }
        })
        .catch((error) => {
          if (!disposed) logger.warn("[desktop-pet] 输入区域更新失败", error);
        })
        .finally(() => {
          flight = false;
          if (!disposed) send();
        });
    };
    const publish = (regions: Rect[]) => {
      const pointerInside =
        latest.current.dragging ||
        Boolean(
          pointer &&
          regions.some(
            (r) =>
              pointer!.x >= r.x &&
              pointer!.x < r.x + r.width &&
              pointer!.y >= r.y &&
              pointer!.y < r.y + r.height,
          ),
        );
      const input = { regions, pointerInside };
      const next = JSON.stringify(input);
      if (next === signature) return;
      signature = next;
      pending = input;
      send();
    };
    const rect = (element: Element, padding = 0): Rect => {
      const r = element.getBoundingClientRect();
      return {
        x: Math.max(0, r.x - padding),
        y: Math.max(0, r.y - padding),
        width: r.width + padding * 2,
        height: r.height + padding * 2,
      };
    };
    const decode = (url: string, rows: number) => {
      source = url;
      if (cache.current?.url === url) {
        masks = cache.current.masks;
        return;
      }
      masks = undefined;
      const image = root.ownerDocument.createElement("img");
      image.src = url;
      void image
        .decode()
        .then(() => {
          if (disposed || source !== url) return;
          const canvas = root.ownerDocument.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context) throw Error("Pet alpha canvas unavailable");
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          masks = {
            idle: createPetAlphaRegions(pixels.data, canvas.width, canvas.height, rows, [0, 3]),
            running: createPetAlphaRegions(pixels.data, canvas.width, canvas.height, rows, [7, 3]),
          };
          cache.current = { url, masks };
          // 不保留整张像素缓冲；长期只持有小网格压缩后的矩形。
          canvas.width = 0;
          canvas.height = 0;
          schedule();
        })
        .catch((error) => {
          if (disposed || source !== url) return;
          logger.warn("[desktop-pet] 无法读取素材命中掩码", error);
          // 解码失败只保留精灵自身小范围，不回退为整窗拦截。
          masks = {
            idle: [{ x: 0, y: 0, width: 1, height: 1 }],
            running: [{ x: 0, y: 0, width: 1, height: 1 }],
          };
          schedule();
        });
    };
    const measure = () => {
      // 隐藏窗口也先量出真实样式和精灵，不能在加载占位或默认块布局时执行首次 show。
      if (view.getComputedStyle(root).display !== "flex") return;
      if (latest.current.dragging) {
        publish([{ x: 0, y: 0, width: view.innerWidth, height: view.innerHeight }]);
        return;
      }
      const regions: Rect[] = [];
      const bubble = root.querySelector('[data-testid="desktop-pet-bubble"]');
      if (bubble && view.getComputedStyle(bubble).visibility !== "hidden")
        regions.push(rect(bubble, 2));
      const sprite = root.querySelector<HTMLElement>('[data-testid="pet-sprite"]');
      const focused = root.querySelector('[data-testid="desktop-pet-body"]:focus-visible');
      if (sprite) {
        const bounds = rect(sprite);
        const strip = sprite.querySelector<HTMLElement>(".pet-market-sprite");
        const url = strip?.style.backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
        if (url && url !== source) {
          const rows = Number.parseFloat(strip!.style.backgroundSize.split(" ")[1]!) / 100;
          decode(url, rows);
        }
        if (!url) {
          if (sprite.dataset.media !== "error") return;
          source = "";
          masks = undefined;
          regions.push(bounds);
        } else if (!masks) return;
        else if (!focused) {
          for (const r of latest.current.running ? masks.running : masks.idle)
            regions.push({
              x: bounds.x + r.x * bounds.width,
              y: bounds.y + r.y * bounds.height,
              width: r.width * bounds.width,
              height: r.height * bounds.height,
            });
        }
        if (focused) regions.push(rect(focused, 2));
      }
      if (sprite) publish(regions);
    };
    function schedule() {
      if (disposed || frame !== null || firstQueued) return;
      if (!confirmed) {
        // 隐藏过的 Electron 窗口可以暂停 rAF；首次命中依赖解码/布局事件，不能依赖先显示。
        firstQueued = true;
        queueMicrotask(() => {
          firstQueued = false;
          if (!disposed) measure();
        });
        return;
      }
      frame = view!.requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    }
    const move = (event: MouseEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      schedule();
    };
    const leave = () => {
      pointer = undefined;
      schedule();
    };
    const observer = new view.MutationObserver(schedule);
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class", "data-media", "data-bubble-open"],
    });
    const resize = new view.ResizeObserver(schedule);
    resize.observe(root);
    for (const node of root.querySelectorAll(
      '[data-testid="pet-sprite"], [data-testid="desktop-pet-bubble"]',
    ))
      resize.observe(node);
    root.ownerDocument.addEventListener("mousemove", move);
    root.ownerDocument.addEventListener("load", schedule, true);
    root.addEventListener("mouseleave", leave);
    root.addEventListener("focusin", schedule);
    root.addEventListener("focusout", schedule);
    view.addEventListener("resize", schedule);
    request.current = schedule;
    schedule();
    return () => {
      disposed = true;
      pending = undefined;
      source = "";
      masks = undefined;
      observer.disconnect();
      resize.disconnect();
      if (frame !== null) view.cancelAnimationFrame(frame);
      root.ownerDocument.removeEventListener("mousemove", move);
      root.ownerDocument.removeEventListener("load", schedule, true);
      root.removeEventListener("mouseleave", leave);
      root.removeEventListener("focusin", schedule);
      root.removeEventListener("focusout", schedule);
      view.removeEventListener("resize", schedule);
      request.current = () => {};
    };
  }, [handle, root]);
  return Boolean(root && handle && prepared?.root === root && prepared.handle === handle);
}
