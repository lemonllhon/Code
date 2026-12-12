import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const pluginId = "plugin-fixture";

async function openPicker(t, query = "plugins", width = 1200) {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width, height: 820 } });
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, [], diagnostics()));
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/provider-accounts.html?${query}`);
  await page.getByTestId("oauth-channel-fixture").waitFor();
  return page;
}

test(
  "OAuth plugin picker handles native cancellation, errors, account management and confirmed removal",
  { timeout: 90_000 },
  async (t) => {
    const page = await openPicker(t);
    const add = page.getByRole("button", { name: "导入 OAuth 插件", exact: true });
    await add.click();
    assert.deepEqual(await page.evaluate(() => window.__providerAccounts.pluginImports), []);
    await page.evaluate(() => {
      window.__providerAccounts.pluginTicket = "invalid";
    });
    await add.click();
    await page.getByRole("alert").waitFor();
    assert.doesNotMatch(await page.locator("body").textContent(), /fixture-private-details/);
    await page.evaluate(() => {
      window.__providerAccounts.pluginTicket = "approved";
    });
    await add.press("Enter");
    const card = page.getByTestId(`oauth-channel-${pluginId}`);
    await card.waitFor();
    assert.match(await card.innerText(), /已导入.*1\.2\.3/);
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__providerAccounts.pluginImports), [
      "invalid",
      "approved",
    ]);
    await add.click();
    await page.getByText(/此插件已导入/).waitFor();
    assert.equal(await card.count(), 1);
    await card.click();
    const dialog = page.getByRole("dialog", { name: "Fixture Extension", exact: true });
    await dialog.getByRole("button", { name: "开始授权", exact: true }).click();
    await dialog.getByLabel("授权码", { exact: true }).fill("fixture-code");
    await dialog.getByRole("button", { name: "完成授权", exact: true }).click();
    await dialog.getByRole("tab", { name: "已登录账号" }).click();
    await dialog.getByTestId("oauth-account-account-1").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.match(await card.innerText(), /1 个账号/);
    const remove = page.getByRole("button", { name: "删除 OAuth 插件 Fixture Extension" });
    await remove.click();
    const alert = page.getByRole("alertdialog");
    await alert.getByRole("button", { name: "取消" }).click();
    await alert.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.__providerAccounts.pluginRemovals), []);
    await remove.click();
    await alert.getByRole("button", { name: "删除", exact: true }).click();
    await card.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.__providerAccounts.pluginRemovals), [
      pluginId,
    ]);
    assert.equal(await page.getByTestId("oauth-channel-fixture").count(), 1);
    await page.getByRole("tab", { name: "API", exact: true }).click();
    await page.getByTestId("model-provider-template-item-fixture-api").waitFor();
    assert.equal(await add.count(), 0);
  },
);

test(
  "OAuth plugins use the Host view on narrow Web layouts without native install controls",
  { timeout: 90_000 },
  async (t) => {
    const page = await openPicker(t, "installed&locale=en-US&theme=light", 320);
    const card = page.getByTestId(`oauth-channel-${pluginId}`);
    await card.waitFor();
    assert.match(await card.innerText(), /Imported.*1\.2\.3/);
    assert.equal(
      await page.getByRole("button", { name: /Import OAuth plugin|Remove OAuth plugin/ }).count(),
      0,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await card.press("Enter");
    await page.getByRole("dialog", { name: "Fixture Extension", exact: true }).waitFor();
  },
);

test(
  "OAuth plugin ticket issued after switching Host is discarded",
  { timeout: 90_000 },
  async (t) => {
    const page = await openPicker(t);
    await page.evaluate(() => {
      window.__providerAccounts.pluginTicket = "defer";
    });
    await page.getByRole("button", { name: "导入 OAuth 插件" }).click();
    await page.waitForFunction(() => !!window.__providerAccounts.resolvePluginTicket);
    await page.evaluate(() => window.__providerAccounts.switchHost());
    await page
      .getByRole("button", { name: /导入 OAuth 插件|正在导入/ })
      .waitFor({ state: "detached" });
    await page.getByTestId("oauth-channel-fixture").waitFor();
    await page.evaluate(() => window.__providerAccounts.resolvePluginTicket("approved"));
    assert.deepEqual(await page.evaluate(() => window.__providerAccounts.pluginImports), []);
  },
);
