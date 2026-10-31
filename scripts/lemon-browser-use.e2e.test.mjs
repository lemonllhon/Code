import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { chromium } from "playwright-core";
import { createManagedCdpBrowserRuntime } from "../apps/lcode-cli/packages/adapters/src/browser/index.ts";
import { buildBrowserUsePluginBundles } from "../apps/lcode-cli/packages/browser-use-plugin/scripts/build.mjs";

test(
  "Lemon 浏览器 SDK 通过现有 Host transport 完成真实页面导航、输入、点击和截图",
  { timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lemon-browser-e2e-"));
    const pluginRoot = resolve(
      import.meta.dirname,
      "../apps/lcode-cli/packages/browser-use-plugin",
    );
    const outfile = join(root, "browser-client.mjs");
    await buildBrowserUsePluginBundles({ browserClientOutfile: outfile });
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(
        '<!doctype html><html><body><h1>Lemon Browser Use</h1><label>名字<input aria-label="名字"></label><button onclick="document.getElementById(\'result\').textContent=\'你好，\'+document.querySelector(\'input\').value">确认</button><p id="result" role="status"></p></body></html>',
      );
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const runtime = createManagedCdpBrowserRuntime({ executablePath: chromium.executablePath() });
    t.after(async () => {
      await runtime.close();
      await new Promise((done) => server.close(done));
      await rm(root, { recursive: true, force: true });
    });
    const { setupBrowserRuntime } = await import(pathToFileURL(outfile).href);
    await assert.rejects(setupBrowserRuntime({ globals: {} }), /bridge is unavailable/);
    const port = runtime.browserControlPort;
    const globals = {
      [Symbol.for("lcode.node-repl.browser-control-bridge")]: {
        documentationRoot: join(pluginRoot, "docs"),
        assertAvailable() {},
        list: () => port.list({ sessionId: "lemon-browser-e2e" }),
        execute: (browserId, browserGeneration, command) =>
          port.execute({ sessionId: "lemon-browser-e2e", browserId, browserGeneration, command }),
      },
    };
    await setupBrowserRuntime({ globals });
    const browser = await globals.agent.browsers.get("cdp");
    const tab = await browser.tabs.new();
    await tab.goto(`http://127.0.0.1:${server.address().port}`);
    await tab.playwright.getByLabel("名字").fill("Lemon");
    await tab.playwright.getByRole("button", { name: "确认", exact: true }).click();
    assert.match(await tab.playwright.domSnapshot(), /你好，Lemon/);
    const screenshot = await tab.screenshot();
    assert.ok(screenshot.length > 100);
    assert.equal(Buffer.from(screenshot).subarray(1, 4).toString(), "PNG");
    await writeFile(join(root, "verified.png"), screenshot);
    await assert.rejects(tab.goto("file:///private"), /blocked|unsupported|not allowed/i);
  },
);
