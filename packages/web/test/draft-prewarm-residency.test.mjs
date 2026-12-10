import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";

test("unmounting draft panes releases transports and only enabled panes prewarm", async (t) => {
  const ui = fileURLToPath(new URL("../../ui/src/", import.meta.url));
  const bundle = await build({
    stdin: {
      resolveDir: ui,
      contents: `
        import { StrictMode, createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { useDraftSessionPrewarm } from "./features/composer/core/useDraftSessionPrewarm.ts";
        const transports = [];
        const commands = [];
        async function dispatchCommand(type) {
          commands.push(type);
          return { status: "accepted", result: { type: "createSession", sessionId: "fixture" } };
        }
        function Pane({enabled, transportIdentity, workspaceKey}) {
          useDraftSessionPrewarm({ enabled, workspaceKey, paneId: "main", transportIdentity, dispatchCommand });
          return null;
        }
        for (let i = 0; i < 5; i++) {
          const transportIdentity = {};
          transports.push(new WeakRef(transportIdentity));
          const root = createRoot(document.createElement("div"));
          flushSync(() => root.render(createElement(StrictMode, {}, createElement(Pane, {
            enabled: i === 4, workspaceKey: "scope-" + i, transportIdentity,
          }))));
          root.unmount();
        }
        window.report = () => ({ retained: transports.filter(ref => ref.deref()).length, commands });
      `,
    },
    alias: { "@": ui },
    write: false,
    platform: "browser",
    format: "iife",
    bundle: true,
    define: { "process.env.NODE_ENV": '"development"', "import.meta.env.PROD": "false" },
  });
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.LCODE_TEST_BROWSER_PATH
      ? { executablePath: process.env.LCODE_TEST_BROWSER_PATH }
      : {}),
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => window.report().commands.includes("deleteSession"));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.collectGarbage");
  assert.deepEqual(await page.evaluate(() => window.report()), {
    retained: 0,
    commands: ["createSession", "deleteSession"],
  });
});
