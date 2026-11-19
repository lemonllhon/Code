import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const readControlStyle = (control) =>
  control.evaluate((element) => {
    const { borderColor, borderRadius, fontSize, minHeight } = getComputedStyle(element);
    const { x, width, height } = element.getBoundingClientRect();
    return { borderColor, borderRadius, fontSize, minHeight, x, width, height };
  });

test(
  "API provider connection edits, persists and clears request headers",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const { width, locale, theme, manageApiKey, manageHeaders, copy } of [
      {
        width: 1280,
        locale: "zh-CN",
        theme: "sepia-light",
        manageApiKey: /^管理 API Key/u,
        manageHeaders: "管理请求头",
        copy: [
          "添加供应商",
          "创建自定义供应商",
          "新供应商",
          "连接",
          "请求头",
          "添加请求头",
          "请求头名称",
          "请求头值",
          "保存请求头",
          "移除请求头",
          "供应商",
        ],
      },
      {
        width: 390,
        locale: "en-US",
        theme: "zai-dark",
        manageApiKey: /^Manage API keys/u,
        manageHeaders: "Manage request headers",
        copy: [
          "Add provider",
          "Create custom provider",
          "New provider",
          "Connections",
          "Request headers",
          "Add header",
          "Header name",
          "Header value",
          "Save headers",
          "Remove header",
          "Provider",
        ],
      },
    ]) {
      const [
        addProvider,
        create,
        provider,
        connection,
        section,
        add,
        name,
        value,
        save,
        remove,
        picker,
      ] = copy;
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(12_000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-management.html?locale=${locale}&theme=${theme}`,
      );
      await page.getByRole("button", { name: addProvider, exact: true }).click();
      await page.getByRole("tab", { name: "API", exact: true }).click();
      await page.getByRole("button", { name: create, exact: true }).click();
      const management = page.getByTestId("provider-management");
      await management.getByRole("heading", { name: provider, exact: true }).waitFor();
      const id = await management.getAttribute("data-provider-id");
      const headerControl = management.getByRole("button", { name: manageHeaders, exact: true });
      const openHeaders = async () => {
        await management.getByRole("tab", { name: connection, exact: true }).click();
        const keyControl = management.getByRole("button", { name: manageApiKey });
        assert.deepEqual(await readControlStyle(headerControl), await readControlStyle(keyControl));
        await management.getByText(section, { exact: true }).waitFor({ state: "visible" });
        assert.equal(await headerControl.getAttribute("aria-expanded"), "false");
        await headerControl.press("Enter");
        assert.equal(await headerControl.getAttribute("aria-expanded"), "true");
        // 等待展开动画放出整块编辑区，再点击可能随高度变化移动的操作按钮。
        await headerControl.evaluate(async (button) => {
          const panel = document.getElementById(button.getAttribute("aria-controls"));
          await Promise.all(
            panel.getAnimations({ subtree: true }).map((animation) => animation.finished),
          );
        });
      };
      const waitForHeaders = (expected) =>
        page.waitForFunction(
          async ({ id, expected }) => {
            const view = await window.__providerManagement.view();
            const headers = view.providers.find((entry) => entry.providerId === id)?.personalConfig
              ?.api?.headers;
            return JSON.stringify(headers) === JSON.stringify(expected);
          },
          { id, expected },
        );
      const addHeader = management.getByRole("button", { name: add, exact: true });
      const names = management.getByRole("textbox", { name, exact: true });
      const values = management.getByRole("textbox", { name: value, exact: true });
      const saveHeaders = management.getByRole("button", { name: save, exact: true });
      const removeHeaders = management.getByRole("button", { name: remove, exact: true });
      await openHeaders();
      await addHeader.click();
      await names.first().fill("User-Agent");
      await values.first().fill("fixture-client/1.0");
      const valueBox = await values.first().boundingBox();
      const addBox = await addHeader.boundingBox();
      assert.ok(valueBox && addBox && addBox.y - valueBox.y - valueBox.height >= 4);
      await addHeader.click();
      await names.last().fill("user-agent");
      await values.last().fill("duplicate");
      await saveHeaders.click();
      assert.equal(await names.last().getAttribute("aria-invalid"), "true");
      await names.last().fill("invalid name");
      await saveHeaders.click();
      assert.equal(await names.last().getAttribute("aria-invalid"), "true");
      await names.last().fill("X-Fixture");
      await values.last().fill("enabled");
      await saveHeaders.click();
      await waitForHeaders({ "User-Agent": "fixture-client/1.0", "X-Fixture": "enabled" });

      await page.reload();
      await management.waitFor();
      const navButton = page
        .locator("[data-model-provider-navigation-scroll]")
        .getByRole("button", { name: provider, exact: true });
      if (await navButton.isVisible()) await navButton.click();
      else {
        await page.getByRole("combobox", { name: picker, exact: true }).click();
        await page.getByRole("option", { name: provider, exact: true }).click();
      }
      await openHeaders();
      assert.deepEqual(
        await values.all().then((rows) => Promise.all(rows.map((row) => row.inputValue()))),
        ["fixture-client/1.0", "enabled"],
      );
      await values.first().fill("fixture-client/2.0");
      await removeHeaders.last().click();
      await saveHeaders.click();
      await waitForHeaders({ "User-Agent": "fixture-client/2.0" });
      await removeHeaders.first().click();
      await saveHeaders.click();
      await waitForHeaders({});
      await page.close();
    }
  },
);
