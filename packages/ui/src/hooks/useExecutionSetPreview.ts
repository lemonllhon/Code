import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";

const compactQuery = "(width < 640px)";
const compactSnapshot = () =>
  typeof window !== "undefined" && window.matchMedia(compactQuery).matches;
const serverSnapshot = () => false;
function subscribeCompact(onChange: () => void) {
  const media = window.matchMedia(compactQuery);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** 本行的临时查看状态；不写入会话展开偏好或工作集 owner。 */
export function useExecutionSetPreview() {
  const [open, setOpen] = useState(false);
  const compact = useSyncExternalStore(subscribeCompact, compactSnapshot, serverSnapshot);
  const hover = useRef(false);
  const returnFocus = useRef(false);
  const menuRequested = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  useEffect(() => cancelClose, [cancelClose]);
  const dismiss = () => {
    cancelClose();
    setOpen(false);
  };
  const show = () => {
    cancelClose();
    hover.current = false;
    returnFocus.current = true;
    setOpen(true);
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || !hover.current) return;
    cancelClose();
    // 名称与 Portal 不共享 DOM 父级；延迟只跨越两者间隙，不延迟任何业务事实。
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (!hover.current || content.current?.contains(content.current.ownerDocument.activeElement))
        return;
      setOpen(false);
    }, 150);
  };
  return {
    open,
    side: compact ? ("bottom" as const) : ("right" as const),
    showFromMenu: () => {
      menuRequested.current = true;
    },
    menuProps: {
      onCloseAutoFocus: (event: Event) => {
        if (!menuRequested.current) return;
        // 菜单退场的默认还焦会被新浮层识别为外部焦点，必须完成交接后再打开。
        event.preventDefault();
        menuRequested.current = false;
        queueMicrotask(show);
      },
    },
    dismiss,
    onOpenChange: (next: boolean) => (next ? show() : dismiss()),
    triggerProps: {
      ref: trigger,
      onPointerEnter: (event: PointerEvent) => {
        if (event.pointerType !== "mouse" || event.buttons) return;
        cancelClose();
        if (!open) {
          hover.current = true;
          returnFocus.current = false;
          setOpen(true);
        }
      },
      onPointerLeave: leave,
    },
    contentProps: {
      ref: content,
      onPointerEnter: cancelClose,
      onPointerLeave: leave,
      onPointerDownCapture: () => {
        hover.current = false;
      },
      onFocusCapture: () => {
        hover.current = false;
      },
      onOpenAutoFocus: (event: Event) => {
        if (hover.current) event.preventDefault();
      },
      onInteractOutside: () => {
        // 用户已点击或聚焦别处时，关闭不能把焦点抢回工作集标题。
        returnFocus.current = false;
      },
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault();
        if (returnFocus.current) trigger.current?.focus();
      },
    },
  };
}
