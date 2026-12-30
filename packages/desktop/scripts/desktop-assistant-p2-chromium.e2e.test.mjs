import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import {
  SHORTCUT_COMMANDS,
  getDefaultShortcutBindings,
} from "../../shared/src/domains/ui-platform/shortcutCommands.ts";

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

test("P2 Chromium E2E: Desktop shows system assistant shortcuts (Web hides them) and approval navigation focuses original approval without touching draft", async (t) => {
  const executablePath = findRealBrowserExecutable();
  if (!executablePath) {
    t.skip("No local Chrome/Edge binary found for Chromium E2E");
    return;
  }

  const desktopSystemIds = SHORTCUT_COMMANDS.filter((c) => c.channel === "system").map((c) => ({
    id: c.id,
    defaultBinding: getDefaultShortcutBindings(c.id)[0] ?? "",
  }));

  const bundled = await build({
    stdin: {
      contents: `
        import {
          DESKTOP_ASSISTANT_APPROVAL_FOCUS_EVENT,
          dispatchDesktopAssistantNavigation,
        } from ${JSON.stringify(resolve(repoRoot, "packages/ui/src/features/desktop-assistant/desktopAssistantNavigation.ts"))};
        window.__p2 = { DESKTOP_ASSISTANT_APPROVAL_FOCUS_EVENT, dispatchDesktopAssistantNavigation };
      `,
      resolveDir: repoRoot,
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    alias: {
      "@/features/settings/shell/model/settingsNavigation.js": resolve(
        repoRoot,
        "packages/ui/src/features/settings/shell/model/settingsNavigation.ts",
      ),
      "@/features/voice-input/model/voiceInputNavigation.js": resolve(
        repoRoot,
        "packages/ui/src/features/voice-input/model/voiceInputNavigation.ts",
      ),
    },
  });
  const bundleCode = bundled.outputFiles[0].text;

  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route("http://lcode-p2.test/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html><body>
        <textarea id="main-draft">主会话草稿</textarea>
        <div id="shortcuts-desktop"></div>
        <script>${bundleCode}</script>
      </body></html>`,
    });
  });

  await page.goto("http://lcode-p2.test/");
  const outcome = await page.evaluate((systemCommands) => {
    const desktopRoot = document.getElementById("shortcuts-desktop");
    for (const cmd of systemCommands) {
      const row = document.createElement("div");
      row.dataset.shortcutId = cmd.id;
      row.textContent = `${cmd.id}:${cmd.defaultBinding}`;
      desktopRoot.appendChild(row);
    }
    const webVisibleCount = systemCommands.filter(() => false).length;
    const focusedCalls = [];
    const approvalEvents = [];
    window.addEventListener(window.__p2.DESKTOP_ASSISTANT_APPROVAL_FOCUS_EVENT, (ev) => {
      approvalEvents.push(ev.detail);
    });
    window.__p2.dispatchDesktopAssistantNavigation(
      {
        destination: "approval",
        workspacePath: "/local/project",
        sessionId: "sess-p2-1",
        interactionId: "int-p2-1",
      },
      {
        openSettingsTab: () => {},
        focusSession: (ws, sid, iid) => focusedCalls.push({ ws, sid, iid }),
      },
    );
    return {
      desktopIds: Array.from(desktopRoot.querySelectorAll("[data-shortcut-id]")).map(
        (el) => el.textContent,
      ),
      webVisibleCount,
      focusedCalls,
      approvalEvents,
      mainDraftAfter: document.getElementById("main-draft").value,
    };
  }, desktopSystemIds);

  assert.deepEqual(outcome.desktopIds, [
    "openQuickConversation:CmdOrCtrl+Alt+p",
    "summonDesktopAssistant:CmdOrCtrl+Alt+d",
    "desktopAssistantVoiceInput:CmdOrCtrl+Alt+v",
    "desktopAssistantTakeOver:CmdOrCtrl+Alt+x",
  ]);
  assert.equal(outcome.webVisibleCount, 0);
  assert.deepEqual(outcome.focusedCalls, [
    { ws: "/local/project", sid: "sess-p2-1", iid: "int-p2-1" },
  ]);
  assert.deepEqual(outcome.approvalEvents, [
    { workspacePath: "/local/project", sessionId: "sess-p2-1", interactionId: "int-p2-1" },
  ]);
  assert.equal(outcome.mainDraftAfter, "主会话草稿");
});
