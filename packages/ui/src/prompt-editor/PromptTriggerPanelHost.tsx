import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useOwnerDocument } from "@/components/ui/owner-document.js";
import {
  collectVerticalScrollClipAncestors,
  resolvePromptTriggerPanelLayout,
  resolveVerticalScrollClipBounds,
} from "@/prompt-editor/promptTriggerPanelPosition.js";

/**
 * 共享输入壳触发面板的独立浮层宿主。
 *
 * 根因：SlashCommandPlugin 与 MentionPlugin 原先 portal 到 `<form>` 内的 `absolute bottom-full` 节点，
 * 导致行内消息编辑框位于时间线顶部时面板被 `overflow-y-auto` 硬裁切，且贴底时受消息层遮罩与底部 dock 影响。
 * 修复依据：portal 到 `ownerDocument.body` 下的 `fixed z-[60]` 容器，仅在存在挂载面板时监听滚动/缩放，
 * 按 `<form>` 锚点实时切换上下方向并下发 `--prompt-trigger-panel-max-height`。
 */
export function PromptTriggerPanelHost({
  anchorElement,
  onContainerChange,
}: {
  anchorElement: HTMLElement | null;
  onContainerChange: (container: HTMLDivElement | null) => void;
}) {
  const contextDocument = useOwnerDocument();
  const ownerDocument =
    contextDocument ??
    anchorElement?.ownerDocument ??
    (typeof document !== "undefined" ? document : null);
  const [hostElement, setHostElement] = useState<HTMLDivElement | null>(null);
  const onContainerChangeRef = useRef(onContainerChange);
  onContainerChangeRef.current = onContainerChange;

  const handleHostRef = useCallback((node: HTMLDivElement | null) => {
    setHostElement(node);
    onContainerChangeRef.current(node);
  }, []);

  useLayoutEffect(() => {
    if (!hostElement || !ownerDocument) {
      return;
    }

    const hideHost = () => {
      hostElement.style.visibility = "hidden";
      hostElement.style.pointerEvents = "none";
      hostElement.removeAttribute("data-side");
    };

    const syncLayout = () => {
      if (hostElement.childElementCount === 0 || !anchorElement || !anchorElement.isConnected) {
        hideHost();
        return;
      }

      const view = anchorElement.ownerDocument.defaultView;
      if (!view) {
        hideHost();
        return;
      }

      const ancestors = collectVerticalScrollClipAncestors(anchorElement);
      const layout = resolvePromptTriggerPanelLayout({
        anchorRect: anchorElement.getBoundingClientRect(),
        viewportWidth: view.innerWidth,
        viewportHeight: view.innerHeight,
        clipBounds: resolveVerticalScrollClipBounds(ancestors),
      });

      if (!layout.visible) {
        hideHost();
        return;
      }

      hostElement.dataset.side = layout.side;
      hostElement.style.left = `${layout.left}px`;
      hostElement.style.width = `${layout.width}px`;
      if (layout.side === "top") {
        hostElement.style.top = "auto";
        hostElement.style.bottom = `${layout.bottom}px`;
      } else {
        hostElement.style.bottom = "auto";
        hostElement.style.top = `${layout.top}px`;
      }
      hostElement.style.setProperty("--prompt-trigger-panel-max-height", `${layout.maxHeight}px`);
      hostElement.style.visibility = "visible";
      hostElement.style.pointerEvents = "auto";
    };

    let detachActiveListeners: (() => void) | null = null;
    const attachActiveListeners = () => {
      if (detachActiveListeners || !anchorElement || !anchorElement.isConnected) {
        return;
      }
      const anchorDoc = anchorElement.ownerDocument;
      const view = anchorDoc.defaultView;
      if (!view) {
        return;
      }

      const handleScroll = (event: Event) => {
        const target = event.target;
        // 面板内部虚拟列表滚动不会改变锚点位置，避免每次滚列表重复触发外部布局读取。
        if (target instanceof Node && hostElement.contains(target)) {
          return;
        }
        syncLayout();
      };

      anchorDoc.addEventListener("scroll", handleScroll, { capture: true, passive: true });
      view.addEventListener("resize", syncLayout);

      let resizeObserver: ResizeObserver | null = null;
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(syncLayout);
        resizeObserver.observe(anchorElement);
        for (const ancestor of collectVerticalScrollClipAncestors(anchorElement)) {
          resizeObserver.observe(ancestor);
        }
      }

      detachActiveListeners = () => {
        anchorDoc.removeEventListener("scroll", handleScroll, true);
        view.removeEventListener("resize", syncLayout);
        resizeObserver?.disconnect();
        detachActiveListeners = null;
      };
    };

    const syncActivation = () => {
      if (hostElement.childElementCount > 0) {
        attachActiveListeners();
        syncLayout();
      } else {
        detachActiveListeners?.();
        hideHost();
      }
    };

    syncActivation();

    if (typeof MutationObserver === "undefined") {
      return () => {
        detachActiveListeners?.();
      };
    }

    const mutationObserver = new MutationObserver(syncActivation);
    mutationObserver.observe(hostElement, { childList: true });

    return () => {
      mutationObserver.disconnect();
      detachActiveListeners?.();
      hideHost();
    };
  }, [anchorElement, hostElement, ownerDocument]);

  if (!ownerDocument?.body) {
    return null;
  }

  return createPortal(
    <div
      ref={handleHostRef}
      data-prompt-trigger-panel-host="true"
      className="fixed z-[60] [app-region:no-drag]"
      style={{ visibility: "hidden", pointerEvents: "none" }}
    />,
    ownerDocument.body,
  );
}
