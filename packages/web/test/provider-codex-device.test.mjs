import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

register();
const { OpenAIAuthDriver } = await import("../../provider-node/src/provider-auth/native/openai.ts");
const driver = new OpenAIAuthDriver("codex");
const methods = await driver.methods();
await driver.dispose();

for (const [width, locale] of [
  [1280, "zh-CN"],
  [320, "en-US"],
])
  test(
    `Codex device code uses the existing authorization form and cancel path (${width})`,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.addInitScript((methods) => {
        window.__providerAuthorizationChannels = [{ id: "codex", name: "ChatGPT", methods }];
      }, methods);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-accounts.html?locale=${locale}`,
      );
      await page.getByRole("tab", { name: "OAuth", exact: true }).click();
      await page.getByTestId("oauth-channel-codex").click();
      await page
        .getByLabel(locale === "zh-CN" ? "授权方式" : "Authorization method", { exact: true })
        .click();
      await page
        .getByRole("option", { name: locale === "zh-CN" ? /设备码/ : "Sign in with a device code" })
        .click();
      assert.equal(await page.evaluate(() => window.__providerAccounts.starts.length), 0);
      await page.evaluate(() => {
        window.__providerAccounts.authorizationMethod = "auto";
        window.__providerAccounts.authorizationInstructions = "Enter code: ABCD-EFGH";
      });
      await page
        .getByRole("button", {
          name: locale === "zh-CN" ? "开始授权" : "Start authorization",
          exact: true,
        })
        .click();
      await page.getByText(/ABCD-EFGH/).waitFor();
      const screenshots = new URL("../../../.artifacts/oauth-settings/", import.meta.url);
      await mkdir(screenshots, { recursive: true });
      await page.screenshot({
        path: fileURLToPath(new URL(`codex-device-${width}.png`, screenshots)),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(() => window.__providerAccounts.starts[0].methodId),
        "device",
      );
      assert.equal(
        await page
          .getByLabel(locale === "zh-CN" ? "授权码" : "Authorization code", { exact: true })
          .count(),
        0,
      );
      await page
        .getByRole("button", {
          name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
          exact: true,
        })
        .click();
      await page.waitForFunction(() => window.__providerAccounts.cancelled.length === 1);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
    },
  );
