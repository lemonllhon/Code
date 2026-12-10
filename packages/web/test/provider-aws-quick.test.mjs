import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

register();
const { createAuthDriver } = await import("../../provider-node/src/index.ts");
const { PROVIDER_AUTH_CHANNELS } =
  await import("../../services/src/domains/providers/model-provider/providerAccountStoreSchema.ts");
assert.equal(PROVIDER_AUTH_CHANNELS.filter((c) => c.id === "aws-quick").length, 1);
const driver = await createAuthDriver("aws-quick");
let channel, instructions;
try {
  channel = { id: "aws-quick", name: "Amazon Quick", methods: await driver.methods() };
  instructions = (await driver.authorize("1", {}, AbortSignal.timeout(10000))).instructions;
} finally {
  await driver.dispose();
}

for (const [width, locale] of [
  [1280, "zh-CN"],
  [320, "en-US"],
]) {
  test(
    `Quick real methods, copy callback and cancellation (${width}/${locale})`,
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
      await page.getByTestId("oauth-channel-aws-quick").click();
      const dialog = page.getByRole("dialog");
      const label = locale === "zh-CN" ? "授权方式" : "Authorization method";
      await dialog.getByLabel(label, { exact: true }).click();
      const labels = await page.getByRole("option").allTextContents();
      assert.equal(labels.length, 3);
      assert.equal(new Set(labels).size, 3);
      await page.getByRole("option").nth(1).click();
      assert.match(await dialog.innerText(), /OAuth|ACP/);
      const discovery = dialog.getByLabel(
        locale === "zh-CN"
          ? "首次发现回调地址（可选，用于其他设备）"
          : "Discovery callback address (optional, for another device)",
        { exact: true },
      );
      await discovery.fill("http://127.0.0.1:1/callback?fixture");
      await page.evaluate((value) => {
        window.__providerAccounts.authorizationInstructions = value;
      }, instructions);
      const start = dialog.getByRole("button", {
        name: locale === "zh-CN" ? "开始授权" : "Start authorization",
        exact: true,
      });
      await start.click();
      const callback = dialog.getByLabel(locale === "zh-CN" ? "回调地址" : "Callback address", {
        exact: true,
      });
      await callback.waitFor();
      await callback.fill("http://127.0.0.1:1/?code=fixture&state=fixture");
      const sent = await page.evaluate(() => window.__providerAccounts.starts.at(-1));
      assert.equal(sent.channelId, "aws-quick");
      assert.equal(sent.methodId, "1");
      assert.equal(sent.inputs.discoveryUrl, "http://127.0.0.1:1/callback?fixture");
      const cancelBounds = await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
          exact: true,
        })
        .boundingBox();
      assert.ok(
        cancelBounds.x + cancelBounds.width <= width - 16,
        "cancel action must be fully inside the narrow dialog",
      );
      const artifacts = new URL("../../../.artifacts/aws-quick-ui/", import.meta.url);
      await mkdir(artifacts, { recursive: true });
      await page.screenshot({
        path: fileURLToPath(new URL(`quick-${width}.png`, artifacts)),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
          exact: true,
        })
        .click();
      assert.equal(await callback.count(), 0);
      await start.click();
      await callback.fill("http://127.0.0.1:1/?code=fixture&state=fixture");
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "完成授权" : "Complete authorization",
          exact: true,
        })
        .click();
      await page.waitForFunction(() => window.__providerAccounts.accounts.length === 1);
    },
  );
}
