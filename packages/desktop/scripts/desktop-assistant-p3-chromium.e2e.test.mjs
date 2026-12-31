import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const repoRoot = resolve(import.meta.dirname, "../../..");

function findRealBrowserExecutable() {
  const candidates = [
    process.env.LCODE_TEST_BROWSER_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? null;
}

test("P3 Chromium E2E: Settings renders P3 repair/rollback/bounds recovery, degradation badges, metadata-only diagnostics, and Web hides entry", async (t) => {
  const executablePath = findRealBrowserExecutable();
  if (!executablePath) {
    t.skip("No local Chrome/Edge binary found for Chromium E2E");
    return;
  }

  const bundled = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { LCodeIntlProvider } from ${JSON.stringify(resolve(repoRoot, "packages/ui/src/shared/i18n/IntlProvider.tsx"))};
        import { DesktopAssistantDiagnosticsCard } from ${JSON.stringify(resolve(repoRoot, "packages/ui/src/features/settings/general/DesktopAssistantDiagnosticsCard.tsx"))};
        window.__mountP3 = (container, props) => {
          const root = createRoot(container);
          root.render(
            React.createElement(
              LCodeIntlProvider,
              { initialLocale: "zh-CN" },
              React.createElement(DesktopAssistantDiagnosticsCard, props),
            ),
          );
          return root;
        };
      `,
      resolveDir: resolve(repoRoot, "packages/ui"),
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    jsx: "automatic",
    platform: "browser",
    write: false,
    define: {
      "process.env.NODE_ENV": '"production"',
      global: "window",
    },
    plugins: [
      {
        name: "alias-ui",
        setup(b) {
          b.onResolve({ filter: /^@\// }, (args) => {
            const sub = args.path.slice(2).replace(/\.js$/, "");
            for (const ext of [".tsx", ".ts", ".js"]) {
              const candidate = resolve(repoRoot, "packages/ui/src", sub + ext);
              if (existsSync(candidate)) return { path: candidate };
            }
            return null;
          });
          b.onResolve({ filter: /^@lcode\/shared$/ }, () => ({
            path: resolve(repoRoot, "packages/shared/src/index.ts"),
          }));
        },
      },
    ],
  });
  const bundleCode = bundled.outputFiles[0].text;

  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.route("http://lcode-p3.test/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/bundle.js")) {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        body: bundleCode,
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>`,
    });
  });

  await page.goto("http://lcode-p3.test/", { waitUntil: "networkidle" });
  await page.waitForFunction(() => typeof window.__mountP3 === "function");
  const actions = await page.evaluate(async () => {
    const calls = [];
    const snapshot = {
      status: "stopped",
      pid: null,
      ownerWindowId: 1,
      bindingId: "bind-p3",
      bindingGeneration: 2,
      activeCuaTurnId: null,
      takeoverState: null,
      audioLeaseHolder: null,
      boundsRecovered: true,
      platformCapabilities: {
        platform: "linux",
        arch: "x64",
        displayServer: "wayland",
        nativeWindowSupported: false,
        alwaysOnTopSupported: false,
        pointerReadOnlySupported: false,
        pushToTalkMode: "clickToToggle",
        degradationReasons: ["wayland_positioning_restricted", "helper_legacy_incompatible"],
      },
      componentLifecycle: {
        installedVersion: "0.1.0",
        previousVersion: "0.0.9",
        rollbackAvailable: true,
        pendingUpgradeVersion: null,
        deferredWhileBusy: false,
        binarySizeBytes: 1_536_000,
        lastAction: "install",
        lastActionAt: 1_700_000_000_000,
      },
      metrics: {
        coldLaunchMs: 112,
        warmLaunchMs: 18,
        unknownOutcomeCount: 0,
        timeoutCount: 0,
      },
      component: {
        state: "ready",
        version: "0.1.0",
        protocolVersion: 1,
        expectedProtocolVersion: 1,
        binarySource: "bundled",
        offlineReady: true,
        hasExecutor: false,
        checkedAt: 1_700_000_000_000,
      },
      diagnostics: [
        {
          timestamp: 1_700_000_000_000,
          category: "launch",
          code: "assistant_started",
          durationMs: 112,
        },
      ],
    };

    window.__mountP3(document.getElementById("app"), {
      snapshot,
      supported: true,
      checkingComponent: false,
      managingComponent: false,
      onRecheckComponent: () => calls.push("recheck"),
      onManageComponent: (req) => calls.push(req.action),
    });
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('[data-testid="desktop-assistant-recheck-component"]')) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const recheckBtn = document.querySelector(
      '[data-testid="desktop-assistant-recheck-component"]',
    );
    const repairBtn = document.querySelector('[data-testid="desktop-assistant-repair-component"]');
    const rollbackBtn = document.querySelector(
      '[data-testid="desktop-assistant-rollback-component"]',
    );
    recheckBtn?.click();
    repairBtn?.click();
    rollbackBtn?.click();

    const text = document.body.innerText;

    // 校验 Web / 非受支持环境：所有桌面组件控制按钮禁用且不响应误点。
    const webContainer = document.createElement("div");
    document.body.appendChild(webContainer);
    window.__mountP3(webContainer, {
      snapshot: null,
      supported: false,
      checkingComponent: false,
      managingComponent: false,
      onRecheckComponent: () => calls.push("web-recheck"),
      onManageComponent: (req) => calls.push(`web-${req.action}`),
    });
    for (let i = 0; i < 40; i += 1) {
      if (webContainer.querySelector('[data-testid="desktop-assistant-recheck-component"]')) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const webRecheck = webContainer.querySelector(
      '[data-testid="desktop-assistant-recheck-component"]',
    );
    const webRepair = webContainer.querySelector(
      '[data-testid="desktop-assistant-repair-component"]',
    );
    const webRollback = webContainer.querySelector(
      '[data-testid="desktop-assistant-rollback-component"]',
    );
    webRecheck?.click();
    webRepair?.click();

    return {
      calls,
      hasDegradations: Boolean(
        document.querySelector('[data-testid="desktop-assistant-degradations"]'),
      ),
      htmlLen: document.getElementById("app")?.innerHTML.length ?? 0,
      webDisabled: Boolean(webRecheck?.disabled && webRepair?.disabled && !webRollback),
      text,
    };
  });

  assert.deepEqual(pageErrors, []);
  assert.ok(
    actions.htmlLen > 0,
    `Rendered app container was empty; pageErrors=${JSON.stringify(pageErrors)}`,
  );
  assert.deepEqual(actions.calls, ["recheck", "repair", "rollback"]);
  assert.equal(actions.webDisabled, true);
  assert.equal(actions.hasDegradations, true);
  assert.match(actions.text, /Wayland/);
  assert.match(actions.text, /112 ms/);
  assert.match(actions.text, /18 ms/);
  assert.match(actions.text, /1500 KB/);
  assert.doesNotMatch(actions.text, /SUPER_SECRET_PROMPT|CLIPBOARD_TEXT/);
});
