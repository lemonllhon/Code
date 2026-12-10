import { applyTheme, isThemeValue } from "@lcode/ui/useTheme";
import { THEME_STORAGE_KEY } from "@lcode/ui/theme-config";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Locale, ResourceManagerBridge } from "@lcode/shared";
import "@lcode/ui/styles.css";
import {
  ResourceManagerApp,
  LCodeIntlProvider,
  useLCodeIntl,
  applyUiFontSizePx,
  loadUiFontSizePx,
  subscribeToUiFontSizeStorageChanges,
} from "@lcode/ui";

declare global {
  interface Window {
    resourceManager?: ResourceManagerBridge;
  }
}

// 独立窗口只读取全局偏好并投影，不创建业务 store 或回写主题。
function applyResourceManagerTheme(): void {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  applyTheme(isThemeValue(saved) ? saved : "zai-dark");
}
applyResourceManagerTheme();
window.addEventListener("storage", (event) => {
  if (event.key === THEME_STORAGE_KEY || event.key === null) applyResourceManagerTheme();
});
// 原独立窗口只监听 storage，system 下 OS 变化不会产生 storage 事件。
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (localStorage.getItem(THEME_STORAGE_KEY) === "system") applyResourceManagerTheme();
});
// 资源管理器不创建主窗口的 Zustand store，text-ui-* 无法自动获得持久化基准。
// 首屏前显式应用，运行中再由 storage 事件同步，且不改变 html font-size 或接入业务 Host。
applyUiFontSizePx(loadUiFontSizePx());
subscribeToUiFontSizeStorageChanges();

const bridge = window.resourceManager;

function ResourceManagerContent() {
  const { intl, locale } = useLCodeIntl();
  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = intl.formatMessage({ id: "resourceManager.title" });
  }, [intl, locale]);
  return (
    <ResourceManagerApp
      setSamplingActive={bridge?.setSamplingActive}
      getSnapshot={bridge?.getSnapshot}
      storage={bridge?.storage}
    />
  );
}

function ResourceManagerWindow() {
  const [language, setLanguage] = useState<{ loaded: boolean; locale?: Locale }>({
    loaded: !bridge?.getApplicationLocale,
  });
  useEffect(() => {
    if (!bridge?.getApplicationLocale) return;
    let disposed = false;
    let receivedChange = false;
    // macOS 的 navigator.language 可能仍是英文；只投影 Main 已解析的应用语言，不能写回偏好。
    const unsubscribe = bridge.onApplicationLocaleChanged((locale) => {
      if (disposed) return;
      receivedChange = true;
      setLanguage({ loaded: true, locale });
    });
    void bridge.getApplicationLocale().then(
      (locale) => {
        // 先订阅再读取；期间已发生的语言切换不能被迟到的初始应答覆盖。
        if (!disposed && !receivedChange) setLanguage({ loaded: true, locale });
      },
      () => {
        if (!disposed && !receivedChange) setLanguage({ loaded: true });
      },
    );
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);
  if (!language.loaded) return null;
  return (
    <LCodeIntlProvider resolvedLocale={language.locale}>
      <ResourceManagerContent />
    </LCodeIntlProvider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<ResourceManagerWindow />);
