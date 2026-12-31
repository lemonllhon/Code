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
import { DesktopAssistantDiagnosticsCard } from "./DesktopAssistantDiagnosticsCard.js";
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

test("DesktopAssistantDiagnosticsCard renders P3 repair/rollback, platform degradations, and metadata-only metrics", () => {
  const snapshot = {
    status: "stopped" as const,
    pid: null,
    ownerWindowId: null,
    bindingId: null,
    bindingGeneration: 0,
    activeCuaTurnId: null,
    takeoverState: null,
    audioLeaseHolder: null,
    boundsRecovered: true,
    platformCapabilities: {
      platform: "linux" as const,
      arch: "x64",
      displayServer: "wayland" as const,
      nativeWindowSupported: false,
      alwaysOnTopSupported: false,
      pointerReadOnlySupported: false,
      pushToTalkMode: "clickToToggle" as const,
      degradationReasons: [
        "wayland_positioning_restricted" as const,
        "helper_legacy_incompatible" as const,
      ],
    },
    componentLifecycle: {
      installedVersion: "0.1.0",
      previousVersion: "0.0.9",
      rollbackAvailable: true,
      pendingUpgradeVersion: "0.1.1",
      deferredWhileBusy: true,
      binarySizeBytes: 2_048_000,
      lastAction: "install" as const,
      lastActionAt: 1_700_000_000_000,
    },
    metrics: {
      coldLaunchMs: 140,
      warmLaunchMs: 28,
      unknownOutcomeCount: 0,
      timeoutCount: 0,
    },
    component: {
      state: "ready" as const,
      version: "0.1.0",
      protocolVersion: 1,
      expectedProtocolVersion: 1 as const,
      binarySource: "bundled" as const,
      offlineReady: true,
      hasExecutor: false,
      checkedAt: 1_700_000_000_000,
    },
    diagnostics: [
      {
        timestamp: 1_700_000_000_000,
        category: "component" as const,
        code: "deferred_while_busy",
      },
    ],
  };

  const zhMarkup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <DesktopAssistantDiagnosticsCard
        snapshot={snapshot}
        supported
        checkingComponent={false}
        managingComponent={false}
        onRecheckComponent={() => {}}
        onManageComponent={() => {}}
      />
    </LCodeIntlProvider>,
  );
  assert.match(zhMarkup, /desktop-assistant-repair-component/);
  assert.match(zhMarkup, /desktop-assistant-rollback-component/);
  assert.match(zhMarkup, /desktop-assistant-degradations/);
  assert.match(zhMarkup, /Wayland/);
  assert.match(zhMarkup, /当前任务结束后自动完成组件更新/);
  assert.match(zhMarkup, /140 ms/);
  assert.match(zhMarkup, /2000 KB/);

  const enMarkup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="en-US">
      <DesktopAssistantDiagnosticsCard
        snapshot={snapshot}
        supported
        checkingComponent={false}
        managingComponent={false}
        onRecheckComponent={() => {}}
        onManageComponent={() => {}}
      />
    </LCodeIntlProvider>,
  );
  assert.match(enMarkup, /Repair/);
  assert.match(enMarkup, /Roll back/);
  assert.match(enMarkup, /Platform support &amp; degradations/);
  assert.match(enMarkup, /Component update deferred until idle/);
});

test("dispatchDesktopAssistantNavigation routes settings.voice in one hop to configuration voiceInput card", (t) => {
  const store = new Map<string, string>();
  const events: Array<{ type: string; detail: unknown }> = [];
  const prevWindow = (globalThis as Record<string, unknown>).window;
  t.after(() => {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
  });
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

test("DesktopAssistantSection model selector renders visible bordered trigger even without a workspacePath", () => {
  const platformStub = {} as IPlatformService;
  const servicesStub = {} as never;

  const markup = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <PlatformProvider platform={platformStub}>
        <ServiceProvider services={servicesStub}>
          <DesktopAssistantSection />
        </ServiceProvider>
      </PlatformProvider>
    </LCodeIntlProvider>,
  );
  assert.match(markup, /desktop-assistant-model-trigger/);
  assert.match(markup, /跟随 LCode 默认模型/);
  assert.match(markup, /border-input-border/);
  assert.doesNotMatch(markup, /hidden @xl\/composer:inline-flex/);
});
