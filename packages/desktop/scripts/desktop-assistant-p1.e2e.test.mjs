import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const ui = resolve(desktopRoot, "../ui");

test("Chromium P1 E2E: sidebar desktop assistant entry, missing component popover, settings groups, and one-hop voice navigation", async (t) => {
  const bundle = await build({
    stdin: {
      resolveDir: ui,
      loader: "tsx",
      contents: `
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { WorkspaceSidebarDesktopAssistant } from "@/features/sidebar/tree/WorkspaceSidebarDesktopAssistant.js";
import { DesktopAssistantSection } from "@/features/settings/general/DesktopAssistantSection.js";
import { consumePendingSettingsCardTarget } from "@/features/settings/shell/model/settingsCardIntent.js";
import { consumeInitialSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";

const w = window as any;
w.openCalls = [];
w.recheckCalls = 0;
w.settingsUpdates = [];
w.navigatedSections = [];
w.componentReady = false;
let stateListener: ((s: any) => void) | null = null;
let currentSettings: any = {
  voiceInputEnabled: true,
  desktopAssistant: {
    enabled: true,
    showSidebarEntry: true,
    placement: "top",
    alwaysOnTop: true,
    progressDetail: "compact",
  },
};

function makeSnapshot() {
  return {
    status: w.running ? "running" : "stopped",
    pid: w.running ? 9001 : null,
    ownerWindowId: w.running ? 1 : null,
    bindingId: w.running ? "bind-e2e" : null,
    bindingGeneration: w.running ? 1 : 0,
    audioLeaseHolder: null,
    component: {
      state: w.componentReady ? "ready" : "missing",
      version: w.componentReady ? "0.1.0" : null,
      protocolVersion: w.componentReady ? 1 : null,
      expectedProtocolVersion: 1,
      binarySource: w.componentReady ? "workspace-build" : "none",
      offlineReady: w.componentReady,
      hasExecutor: false,
      checkedAt: 1000,
    },
    diagnostics: [
      { timestamp: 1000, category: "component", code: w.componentReady ? "component_ready" : "component_missing", durationMs: 8 },
    ],
  };
}

const platform: any = {
  getDesktopAssistantSnapshot: async () => makeSnapshot(),
  checkDesktopAssistantComponent: async () => {
    w.recheckCalls += 1;
    w.componentReady = true;
    const snap = makeSnapshot();
    stateListener?.(snap);
    return snap.component;
  },
  openDesktopAssistant: async (req: any) => {
    w.openCalls.push(req);
    if (!w.componentReady) {
      return { ok: false, errorCode: "component_missing", snapshot: makeSnapshot() };
    }
    w.running = true;
    const snap = makeSnapshot();
    stateListener?.(snap);
    return { ok: true, reused: false, snapshot: snap };
  },
  closeDesktopAssistant: async () => {
    w.running = false;
    stateListener?.(makeSnapshot());
  },
  onDesktopAssistantState: (cb: any) => {
    stateListener = cb;
    return () => { stateListener = null; };
  },
};

const settingListeners = new Set<() => void>();
const services: any = {
  settingService: {
    get: async () => currentSettings,
    update: async (patch: any) => {
      w.settingsUpdates.push(patch);
      currentSettings = { ...currentSettings, ...patch };
      for (const fn of settingListeners) fn();
      return currentSettings;
    },
    onDidChange: (cb: any) => {
      settingListeners.add(cb);
      return { dispose: () => settingListeners.delete(cb) };
    },
  },
};

w.readVoiceCardIntent = () => ({
  card: consumePendingSettingsCardTarget(),
  section: consumeInitialSettingsSection("general"),
});

function Harness() {
  const [view, setView] = useState<"sidebar" | "settings">("sidebar");
  w.setView = setView;
  return (
    <LCodeIntlProvider initialLocale="zh-CN">
      <PlatformProvider platform={platform}>
        <ServiceProvider services={services}>
          <TooltipProvider>
            {view === "sidebar" ? (
              <WorkspaceSidebarDesktopAssistant
                workspacePath="/workspace/app"
                activeTaskId="sess-1"
                onOpenSettings={() => setView("settings")}
              />
            ) : (
              <DesktopAssistantSection
                workspacePath="/workspace/app"
                activeTaskId="sess-1"
                onSelectSection={(section) => w.navigatedSections.push(section)}
              />
            )}
          </TooltipProvider>
        </ServiceProvider>
      </PlatformProvider>
    </LCodeIntlProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
`,
    },
    write: false,
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    tsconfig: resolve(ui, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
  });

  const browser = await chromium.launch({ executablePath: process.env.LCODE_TEST_BROWSER_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.setDefaultTimeout(6_000);
  await page.route("http://lcode-p1.test/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: '<!doctype html><html><body><div id="root"></div></body></html>',
    }),
  );
  await page.goto("http://lcode-p1.test/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  // 1. Clicking sidebar button when component is missing shows component-check popover.
  const trigger = page.getByTestId("footer-desktop-assistant-button");
  await trigger.waitFor();
  await trigger.click();
  await page.getByText("尚未检测到兼容的本地 Rust 助手组件").waitFor();

  // 2. Clicking Re-check discovers the ready component, then clicking trigger launches assistant.
  await page.getByRole("button", { name: "重新检测" }).click();
  assert.equal(await page.evaluate(() => window.recheckCalls), 1);
  await page.getByRole("button", { name: "打开桌面助手设置" }).click();

  // 3. Settings page renders all 3 first-screen groups and persists placement change.
  await page.getByTestId("desktop-assistant-settings-section").waitFor();
  await page.getByText("启用与显示").waitFor();
  await page.getByText("已连接的能力").waitFor();
  await page.getByText("组件与诊断").waitFor();
  await page.getByRole("button", { name: "自由悬浮" }).click();
  const updates = await page.evaluate(() => window.settingsUpdates);
  assert.equal(updates.at(-1)?.desktopAssistant?.placement, "floating");

  // 4. Clicking Manage on Voice Input sets exact 1-hop card target (configuration + voiceInput).
  await page.getByTestId("desktop-assistant-manage-voice").click();
  const intent = await page.evaluate(() => window.readVoiceCardIntent());
  assert.deepEqual(intent, { card: "voiceInput", section: "configuration" });

  // 5. Returning to sidebar and clicking trigger launches assistant and renders running indicator.
  await page.evaluate(() => window.setView("sidebar"));
  await trigger.click();
  await page.getByTestId("footer-desktop-assistant-running-dot").waitFor({ state: "attached" });
});
