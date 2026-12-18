import assert from "node:assert/strict";
import test from "node:test";
import { register } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

register();
const { createAuthDriver } = await import("../../provider-node/src/index.ts");

const channelSpecs = [
  ["codex", "Codex"],
  ["claude", "Claude"],
  ["trae-cn", "Trae (CN)"],
  ["aws-quick", "Amazon Quick"],
  ["dumate", "DuMate"],
  ["zai", "Z.AI"],
];

const channels = [];
for (const [id, name] of channelSpecs) {
  const driver = await createAuthDriver(id);
  try {
    channels.push({ id, name, methods: await driver.methods() });
  } finally {
    await driver.dispose?.();
  }
}

for (const [width, locale] of [
  [1280, "zh-CN"],
  [320, "en-US"],
]) {
  test(
    `OAuth copy-link start, device code copy, suppressAutoOpen, and loopback callback paste (${width}/${locale})`,
    { timeout: 120_000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 960 } });
      page.setDefaultTimeout(10_000);
      page.setDefaultNavigationTimeout(30_000);
      await page.addInitScript((value) => {
        window.__providerAuthorizationChannels = value;
      }, channels);

      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-accounts.html?locale=${locale}`,
      );
      await page.getByRole("tab", { name: "OAuth", exact: true }).click();

      // 1. 本地读取类方式不展示「复制授权链接」，浏览器类方式全部展示。
      await page.getByTestId("oauth-channel-zai").click();
      const dialog = page.getByRole("dialog");
      const methodSelectLabel = locale === "zh-CN" ? "授权方式" : "Authorization method";
      assert.equal(await dialog.getByTestId("oauth-copy-link-start").count(), 1);
      await dialog.getByLabel(methodSelectLabel, { exact: true }).click();
      await page.getByRole("option").nth(2).click();
      assert.equal(await dialog.getByTestId("oauth-copy-link-start").count(), 0);
      await page.keyboard.press("Escape");

      // 2. Codex 浏览器回环授权：点击「复制授权链接」不强弹默认浏览器，自动复制 URL，并支持粘贴隔离浏览器回环回调完成授权。
      await page.getByTestId("oauth-channel-codex").click();
      await page.evaluate(() => {
        window.__providerAccounts.opened = [];
        window.__providerAccounts.copied = [];
        window.__providerAccounts.authorizationMethod = "auto";
        window.__providerAccounts.authorizationCanPasteCallback = true;
        window.__providerAccounts.authorizationSuppressAutoOpen = false;
        window.__providerAccounts.authorizationInstructions = null;
      });
      await dialog.getByTestId("oauth-copy-link-start").click();
      await dialog.getByTestId("oauth-authorization-url").waitFor();

      assert.deepEqual(
        await page.evaluate(() => ({
          opened: window.__providerAccounts.opened,
          copied: window.__providerAccounts.copied,
        })),
        {
          opened: [],
          copied: ["https://example.test/authorize"],
        },
      );
      assert.equal(
        await dialog.getByTestId("oauth-authorization-url").textContent(),
        "https://example.test/authorize",
      );
      assert.equal(
        await dialog.getByTestId("oauth-copy-link").textContent(),
        locale === "zh-CN" ? "已复制链接" : "Link copied",
      );

      const optionalCallback = dialog.getByLabel(
        locale === "zh-CN"
          ? "回调地址（可选，浏览器无法自动回调时粘贴）"
          : "Callback address (optional, paste if browser cannot reach this Host)",
        { exact: true },
      );
      await optionalCallback.waitFor();
      const pastedCallback = "http://127.0.0.1:1455/auth/callback?code=isolated-ok&state=st-1";
      await optionalCallback.fill(pastedCallback);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
      );
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "完成授权" : "Complete authorization",
          exact: true,
        })
        .click();
      await page.waitForFunction(() => window.__providerAccounts.accounts.length === 1);
      assert.deepEqual(await page.evaluate(() => window.__providerAccounts.completedCodes), [
        pastedCallback,
      ]);

      // 3. Codex 设备码授权（授权完成后弹窗保持打开以支持继续添加账号）：支持「复制授权链接」+「复制验证码」。
      await dialog.getByLabel(methodSelectLabel, { exact: true }).click();
      await page
        .getByRole("option", {
          name: locale === "zh-CN" ? /设备码/ : "Sign in with a device code",
        })
        .click();
      await page.evaluate(() => {
        window.__providerAccounts.opened = [];
        window.__providerAccounts.copied = [];
        window.__providerAccounts.authorizationMethod = "auto";
        window.__providerAccounts.authorizationCanPasteCallback = false;
        window.__providerAccounts.authorizationInstructions = "Enter code: ABCD-1234";
      });
      await dialog.getByTestId("oauth-copy-link-start").click();
      await dialog.getByTestId("oauth-copy-device-code").waitFor();
      await dialog.getByTestId("oauth-copy-device-code").click();
      assert.deepEqual(
        await page.evaluate(() => ({
          opened: window.__providerAccounts.opened,
          copied: window.__providerAccounts.copied,
        })),
        {
          opened: [],
          copied: ["https://example.test/authorize", "ABCD-1234"],
        },
      );
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "取消授权" : "Cancel authorization",
          exact: true,
        })
        .click();
      await page.keyboard.press("Escape");

      // 4. DuMate 粘贴请求头 Cookie：携带 suppressAutoOpen 时点击「开始授权」也不强弹默认浏览器，且提供复制链接入口。
      await page.getByTestId("oauth-channel-dumate").click();
      await dialog.getByLabel(methodSelectLabel, { exact: true }).click();
      await page.getByRole("option").nth(2).click();
      await page.evaluate(() => {
        window.__providerAccounts.opened = [];
        window.__providerAccounts.copied = [];
        window.__providerAccounts.authorizationMethod = "code";
        window.__providerAccounts.authorizationCanPasteCallback = false;
        window.__providerAccounts.authorizationSuppressAutoOpen = true;
        window.__providerAccounts.authorizationInstructions =
          "Paste the Cookie header value from console.bce.baidu.com.";
      });
      await dialog
        .getByRole("button", {
          name: locale === "zh-CN" ? "开始授权" : "Start authorization",
          exact: true,
        })
        .click();
      await dialog.getByTestId("oauth-copy-link").waitFor();
      await dialog.getByTestId("oauth-copy-link").click();
      assert.deepEqual(
        await page.evaluate(() => ({
          opened: window.__providerAccounts.opened,
          copied: window.__providerAccounts.copied,
        })),
        {
          opened: [],
          copied: ["https://example.test/authorize"],
        },
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
      );
    },
  );
}
