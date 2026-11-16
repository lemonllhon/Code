import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

register();
const { createAuthDriver } = await import("../../provider-node/src/index.ts");
const driver = await createAuthDriver("dumate");
let channel, instructions;
try {
  channel = { id: "dumate", name: "Baidu DuMate", methods: await driver.methods() };
  instructions = (await driver.authorize("1", {}, new AbortController().signal)).instructions;
} finally {
  await driver.dispose();
}
for (const [width, locale] of [
  [1280, "zh-CN"],
  [320, "en-US"],
]) {
  test(
    `DuMate real authorization methods and protected Cookie input (${width}/${locale})`,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 960 } });
      page.setDefaultTimeout(7000);
      page.setDefaultNavigationTimeout(30000);
      await page.addInitScript((value) => {
        window.__providerAuthorizationChannels = [value];
      }, channel);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-accounts.html?locale=${locale}`,
      );
      await page.getByRole("tab", { name: "OAuth", exact: true }).click();
      await page.getByTestId("oauth-channel-dumate").click();
      const dialog = page.getByRole("dialog");
      const methodLabel = locale === "zh-CN" ? "授权方式" : "Authorization method";
      await dialog.getByLabel(methodLabel, { exact: true }).click();
      const options = await page.getByRole("option").allTextContents();
      assert.equal(options.length, 3);
      assert.equal(new Set(options).size, 3);
      await page.getByRole("option").nth(1).click();
      assert.match(await dialog.innerText(), /Cookie/);
      await page.evaluate((value) => {
        window.__providerAccounts.authorizationInstructions = value;
      }, instructions);
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "开始授权" : "Start authorization",
          exact: true,
        })
        .click();
      const input = dialog.getByLabel(
        locale === "zh-CN" ? "请求头 Cookie" : "Request-header Cookie",
        { exact: true },
      );
      await input.waitFor();
      assert.equal(await input.getAttribute("type"), "password");
      assert.equal(await input.getAttribute("autocomplete"), "off");
      assert.match(await dialog.innerText(), /httpOnly/);
      await input.fill("bce-sessionid=fixture; bce-user-info=fixture");
      const artifacts = new URL("../../../.artifacts/dumate-ui/", import.meta.url);
      await mkdir(artifacts, { recursive: true });
      await page.screenshot({
        path: fileURLToPath(new URL(`dumate-${width}.png`, artifacts)),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "完成授权" : "Complete authorization",
          exact: true,
        })
        .click();
      await page.waitForFunction(() => window.__providerAccounts.accounts.length === 1);
      assert.equal(await input.count(), 0);
      assert.equal(
        await page.evaluate(() => window.__providerAccounts.starts.at(-1).methodId),
        "1",
      );
    },
  );
}
