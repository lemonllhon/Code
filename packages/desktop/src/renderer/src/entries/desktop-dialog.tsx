import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DesktopDialogAction, DesktopDialogBridge, DesktopDialogState } from "@lcode/shared";
import { THEME_STORAGE_KEY } from "@lcode/ui/theme-config";
import { applyTheme, isThemeValue } from "@lcode/ui/useTheme";
import {
  applyUiFontSizePx,
  loadUiFontSizePx,
  subscribeToUiFontSizeStorageChanges,
} from "@lcode/ui/ui-font-size";
import "../windows/dialog/desktop-dialog.css";
import {
  DesktopAboutDialogView,
  DesktopEndpointPromptView,
} from "../windows/dialog/DesktopDialogViews.js";
import { DesktopForceUpdateView } from "../windows/dialog/DesktopForceUpdateView.js";

declare global {
  interface Window {
    desktopDialog?: DesktopDialogBridge;
  }
}

// 独立弹窗只投影全局主题与字号偏好，不创建业务 store 或写回设置。
function applyDialogTheme(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    saved = null;
  }
  applyTheme(isThemeValue(saved) ? saved : "zai-dark");
}
applyDialogTheme();
window.addEventListener("storage", (event) => {
  if (event.key === THEME_STORAGE_KEY || event.key === null) applyDialogTheme();
});
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  try {
    if (localStorage.getItem(THEME_STORAGE_KEY) === "system") applyDialogTheme();
  } catch {
    applyDialogTheme();
  }
});
applyUiFontSizePx(loadUiFontSizePx());
subscribeToUiFontSizeStorageChanges();

const bridge = window.desktopDialog;

function DesktopDialogApp() {
  const [state, setState] = useState<DesktopDialogState | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let disposed = false;
    let receivedPush = false;
    const unsubscribe = bridge.onState((nextState) => {
      if (disposed) return;
      receivedPush = true;
      setState(nextState);
    });
    void bridge.getInitialState().then((initial) => {
      if (!disposed && !receivedPush && initial) {
        setState(initial);
      }
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!state) return;
    document.documentElement.lang = state.locale;
    if (state.kind === "about") {
      document.title = state.applicationName;
    } else if (state.kind === "endpoint-prompt") {
      document.title = state.title;
    } else {
      document.title = state.title;
    }
  }, [state]);

  const handleAction = useCallback((action: DesktopDialogAction) => {
    bridge?.dispatch(action);
  }, []);

  const handleSetHeight = useCallback((height: number) => {
    bridge?.setHeight(height);
  }, []);

  if (!state) return null;

  if (state.kind === "about") {
    return <DesktopAboutDialogView state={state} onAction={handleAction} />;
  }
  if (state.kind === "endpoint-prompt") {
    return <DesktopEndpointPromptView state={state} onAction={handleAction} />;
  }
  return (
    <DesktopForceUpdateView state={state} onAction={handleAction} onSetHeight={handleSetHeight} />
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<DesktopDialogApp />);
