import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IPlatformService } from "@lcode/shared";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { consumePendingSettingsCardTarget } from "@/features/settings/shell/model/settingsCardIntent.js";
import { consumeInitialSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import { dispatchDesktopAssistantNavigation } from "@/features/desktop-assistant/desktopAssistantNavigation.js";
import { DesktopAssistantSection } from "./DesktopAssistantSection.js";

test("DesktopAssistantSection renders all three first-screen groups in Chinese and English", () => {
  const platformStub = {} as IPlatformService;
  const servicesStub = {} as never;

  const zhMarkup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <PlatformProvider platform={platformStub}>
        <ServiceProvider services={servicesStub}>
          <DesktopAssistantSection workspacePath="/workspace/app" />
        </ServiceProvider>
      </PlatformProvider>
    </LCodeIntlProvider>,
  );
  assert.match(zhMarkup, /启用与显示/);
  assert.match(zhMarkup, /已连接的能力/);
  assert.match(zhMarkup, /组件与诊断/);
  assert.match(zhMarkup, /显示侧边栏入口/);
  assert.match(zhMarkup, /desktop-assistant-manage-voice/);
  assert.match(zhMarkup, /desktop-assistant-recheck-component/);

  const enMarkup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="en-US">
      <PlatformProvider platform={platformStub}>
        <ServiceProvider services={servicesStub}>
          <DesktopAssistantSection workspacePath="/workspace/app" />
        </ServiceProvider>
      </PlatformProvider>
    </LCodeIntlProvider>,
  );
  assert.match(enMarkup, /Enable &amp; display/);
  assert.match(enMarkup, /Connected capabilities/);
  assert.match(enMarkup, /Component &amp; diagnostics/);
});

test("dispatchDesktopAssistantNavigation routes settings.voice in one hop to configuration voiceInput card", () => {
  const store = new Map<string, string>();
  const events: Array<{ type: string; detail: unknown }> = [];
  (globalThis as Record<string, unknown>).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    dispatchEvent: (ev: { type: string; detail?: unknown }) => {
      events.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  let openedSettings = 0;
  const focused: Array<{ workspacePath?: string; sessionId?: string }> = [];

  dispatchDesktopAssistantNavigation(
    { destination: "settings.voice" },
    {
      openSettingsTab: () => {
        openedSettings += 1;
      },
      focusSession: (workspacePath, sessionId) => {
        focused.push({ workspacePath, sessionId });
      },
    },
  );
  assert.equal(openedSettings, 1);
  assert.equal(consumePendingSettingsCardTarget(), "voiceInput");
  assert.equal(consumeInitialSettingsSection("general"), "configuration");

  dispatchDesktopAssistantNavigation(
    { destination: "session", workspacePath: "/workspace/app", sessionId: "sess-1" },
    {
      openSettingsTab: () => {
        openedSettings += 1;
      },
      focusSession: (workspacePath, sessionId) => {
        focused.push({ workspacePath, sessionId });
      },
    },
  );
  assert.deepEqual(focused, [{ workspacePath: "/workspace/app", sessionId: "sess-1" }]);
  assert.ok(events.length >= 2);
});
