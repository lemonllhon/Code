import type {
  IPlatformService,
  QuickConversationWindowControl,
  DesktopPetInputRegions,
  QuickConversationWindowHandle,
} from "@lcode/shared";

export const openDesktopQuickConversationWindow: NonNullable<
  IPlatformService["openQuickConversationWindow"]
> = ({ id, width, height, kind = "chat" }) => {
  const child = window.open(
    "about:blank",
    `lcode-${kind === "pet" ? "pet" : "quick"}-${id}`,
    `popup=yes,width=${Math.round(width)},height=${Math.round(height)}`,
  );
  if (!child) return null;
  const control = (
    action: Exclude<QuickConversationWindowControl["action"], "move" | "menu" | "input-regions">,
    value?: boolean,
  ) =>
    window.lcode.controlQuickConversationWindow(
      action === "topmost" ? { id, kind, action, value: value === true } : { id, kind, action },
    );
  const handle: QuickConversationWindowHandle = {
    document: child.document,
    show: () => control("show"),
    hide: () => control("hide"),
    dispose: () => control("dispose"),
    setAlwaysOnTop: (value) => control("topmost", value),
    focusOwner: () => control("focus-owner"),
    onCloseRequested(handler) {
      child.addEventListener("lcode-quick-window-close-requested", handler);
      return () => child.removeEventListener("lcode-quick-window-close-requested", handler);
    },
  };
  if (kind === "pet") {
    handle.bindPetTarget = (targetId) => ({
      document: child.document,
      focusOwner: () =>
        window.lcode.controlQuickConversationWindow({ id, targetId, kind, action: "focus-owner" }),
      setInputRegions: (input: DesktopPetInputRegions) =>
        window.lcode.controlQuickConversationWindow({
          id,
          targetId,
          kind,
          action: "input-regions",
          ...input,
        }),
      moveTo: (x: number, y: number) =>
        window.lcode.controlQuickConversationWindow({
          id,
          targetId,
          kind,
          action: "move",
          x: Math.round(x),
          y: Math.round(y),
        }),
      showMenu: () =>
        window.lcode.controlQuickConversationWindow({
          id,
          targetId,
          kind,
          action: "menu",
          locale: document.documentElement.lang.startsWith("zh") ? "zh-CN" : "en-US",
        }),
    });
  }
  return handle;
};

export const registerDesktopQuickConversationTarget: NonNullable<
  IPlatformService["registerQuickConversationTarget"]
> = (id, onRequest, petWindowId) => {
  const unsubscribe = window.lcode.onQuickConversationRequested((request) => {
    if (request.id === id) onRequest();
  });
  return {
    ready: window.lcode.setQuickConversationTarget({ id, available: true, petWindowId }),
    dispose() {
      unsubscribe();
      return window.lcode.setQuickConversationTarget({ id, available: false });
    },
  };
};
