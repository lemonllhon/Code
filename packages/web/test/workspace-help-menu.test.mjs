import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("help still opens with product docs and community hidden", { timeout: 240_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);

  for (const [locale, help, docs, community, resourceManager, update, about] of [
    ["zh-CN", "帮助", "产品文档", "用户社群", "资源管理器", "检查更新", "关于 LCode"],
    [
      "en-US",
      "Help",
      "Product docs",
      "User community",
      "Resource manager",
      "Check for updates",
      "About LCode",
    ],
  ]) {
    for (const platform of ["desktop", "web"]) {
      await t.test(`${locale} ${platform}`, async () => {
        const query = new URLSearchParams({ locale, platform });
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/workspace-help-menu.html?${query}`);
        await page.getByRole("button", { name: help, exact: true }).click();
        const menu = page.getByRole("menu");
        await menu.waitFor();
        for (const name of [docs, community]) {
          assert.equal(await menu.getByRole("menuitem", { name, exact: true }).count(), 0, name);
        }

        const flavor = await page.locator("main").getAttribute("data-product-flavor");
        const items =
          platform === "desktop"
            ? [resourceManager, ...(flavor === "production" ? [update] : []), about]
            : [];
        assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), items);
      });
    }
  }
});
