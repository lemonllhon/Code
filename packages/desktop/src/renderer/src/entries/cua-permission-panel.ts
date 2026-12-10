import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { CuaPermissionPanelState } from "@lcode/shared";
import { THEME_STORAGE_KEY } from "@lcode/ui/theme-config";
import { applyTheme, isThemeValue } from "@lcode/ui/useTheme";
import {
  CuaPermissionPanelApp,
  type CuaPermissionPanelBridge,
  type CuaPermissionPanelSnapshot,
  type CuaPermissionPanelStore,
} from "../windows/cua-permission/CuaPermissionPanelApp.js";

declare global {
  interface Window {
    cuaPermissionPanel?: CuaPermissionPanelBridge;
  }
}

function applyPanelTheme(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    saved = null;
  }
  applyTheme(isThemeValue(saved) ? saved : "zai-dark");
}

applyPanelTheme();
window.addEventListener("storage", (event) => {
  if (event.key === THEME_STORAGE_KEY || event.key === null) applyPanelTheme();
});
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  try {
    if (localStorage.getItem(THEME_STORAGE_KEY) === "system") applyPanelTheme();
  } catch {
    applyPanelTheme();
  }
});

const bridge = window.cuaPermissionPanel;
const listeners = new Set<() => void>();
let snapshot: CuaPermissionPanelSnapshot = {
  state: undefined,
  helperDisplayName: "LCode Computer Use",
  prepareSettled: false,
};

function notify(): void {
  for (const listener of listeners) listener();
}

// 同步订阅 onState 与预热 prepareDrag，避免首屏挂载前或测试注入时丢失早期状态推送。
bridge?.onState?.((state: CuaPermissionPanelState) => {
  snapshot = { ...snapshot, state };
  notify();
});

bridge
  ?.prepareDrag?.()
  .then((result) => {
    snapshot = {
      ...snapshot,
      helperDisplayName: result?.helperDisplayName || snapshot.helperDisplayName,
      prepareSettled: true,
    };
    notify();
  })
  .catch(() => {
    snapshot = { ...snapshot, prepareSettled: true };
    notify();
  });

const store: CuaPermissionPanelStore = {
  getSnapshot: () => snapshot,
  subscribe: (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(createElement(CuaPermissionPanelApp, { bridge, store }));
}
