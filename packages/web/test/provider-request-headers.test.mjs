import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "API lists custom creation first and renders every bundled template icon",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const config = JSON.parse(
      await readFile(
        new URL("../../../config/provider/lcode-builtin.json", import.meta.url),
        "utf8",
      ),
    );
    const templates = config.config.providerConfigRules.templateRules;
    for (const [width, shell, locale, theme, add, create, name] of [
      [1280, "desktop", "zh-CN", "sepia-light", "添加供应商", "创建自定义供应商", "新供应商"],
      [320, "web", "en-US", "zai-dark", "Add provider", "Create custom provider", "New provider"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-management.html?allTemplates&locale=${locale}&theme=${theme}&settingsShell=${shell}`,
      );
      await page.getByRole("button", { name: add, exact: true }).click();
      await page.getByRole("tab", { name: "API", exact: true }).click();
      const panel = page.getByRole("tabpanel", { name: "API" });
      const cards = panel.getByRole("button");
      const custom = panel.getByRole("button", { name: create, exact: true });
      assert.equal(
        await cards.first().getAttribute("data-testid"),
        await custom.getAttribute("data-testid"),
      );
      assert.equal(await cards.count(), templates.length + 2);
      const assets = panel.locator("[data-provider-logo]");
      await page.waitForFunction((count) => {
        const images = [...document.querySelectorAll('[role="tabpanel"] img[data-provider-logo]')];
        return (
          images.length === count && images.every((img) => img.complete && img.naturalWidth > 0)
        );
      }, templates.length);
      assert.deepEqual(
        (
          await assets.evaluateAll((icons) => icons.map((icon) => icon.dataset.providerLogo))
        ).sort(),
        templates.map(({ config }) => config.logo.key).sort(),
      );
      const fallback = panel.getByRole("button", {
        name: locale === "zh-CN" ? "测试模板" : "Test template",
        exact: true,
      });
      assert.equal(await fallback.locator("svg.lucide-plug").count(), 1);
      assert.equal(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
      await custom.press("Enter");
      const management = page.getByTestId("provider-management");
      const heading = management.getByRole("heading", { name, exact: true });
      await heading.waitFor();
      assert.equal(await heading.locator("..").locator("svg.lucide-plug").count(), 1);
      await page.close();
    }
  },
);

const readControlStyle = (control) =>
  control.evaluate((element) => {
    const { borderColor, borderRadius, fontSize, minHeight } = getComputedStyle(element);
    const { y, width, height } = element.getBoundingClientRect();
    return { borderColor, borderRadius, fontSize, minHeight, y, width, height };
  });

test(
  "API provider connection edits, persists and clears request headers",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const {
      width,
      height,
      shell,
      locale,
      theme,
      manageApiKey,
      manageHeaders,
      cancel,
      copy,
    } of [
      {
        width: 1280,
        height: 700,
        shell: "desktop",
        locale: "zh-CN",
        theme: "sepia-light",
        manageApiKey: /^管理 API Key/u,
        manageHeaders: "管理请求头",
        cancel: "取消",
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
        width: 320,
        height: 620,
        shell: "web",
        locale: "en-US",
        theme: "zai-dark",
        manageApiKey: /^Manage API keys/u,
        manageHeaders: "Manage request headers",
        cancel: "Cancel",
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
      const page = await browser.newPage({ viewport: { width, height } });
      page.setDefaultTimeout(12_000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-management.html?locale=${locale}&theme=${theme}&settingsShell=${shell}`,
      );
      await page.getByRole("button", { name: addProvider, exact: true }).click();
      await page.getByRole("tab", { name: "API", exact: true }).click();
      await page.getByRole("button", { name: create, exact: true }).click();
      const management = page.getByTestId("provider-management");
      await management.getByRole("heading", { name: provider, exact: true }).waitFor();
      const id = await management.getAttribute("data-provider-id");
      const headerControl = management.getByRole("button", { name: manageHeaders, exact: true });
      const outer = page.locator("[data-settings-panel-frame] main");
      const detail = page.locator("[data-model-provider-detail-scroll]");
      const dialog = page.getByRole("dialog", { name: manageHeaders, exact: true });
      const addHeader = dialog.getByRole("button", { name: add, exact: true });
      const names = dialog.getByRole("textbox", { name, exact: true });
      const values = dialog.getByRole("textbox", { name: value, exact: true });
      const saveHeaders = dialog.getByRole("button", { name: save, exact: true });
      const removeHeaders = dialog.getByRole("button", { name: remove, exact: true });
      const openConnection = async () => {
        await management.getByRole("tab", { name: connection, exact: true }).click();
        assert.ok(
          await outer.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
          "provider shell must fit without an outer vertical scrollbar",
        );
        assert.equal(
          await management
            .getByRole("tablist")
            .evaluate((el) => getComputedStyle(el.parentElement).overflowY),
          "hidden",
        );
        const keyControl = management.getByRole("button", { name: manageApiKey });
        assert.deepEqual(await readControlStyle(headerControl), await readControlStyle(keyControl));
        const keyBox = await keyControl.boundingBox();
        const headerBox = await headerControl.boundingBox();
        assert.ok(keyBox.x + keyBox.width < headerBox.x);
        await management.getByText(section, { exact: true }).waitFor({ state: "visible" });
      };
      const openHeaders = async () => {
        await headerControl.press("Enter");
        await dialog.waitFor();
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
      await openConnection();
      await headerControl.focus();
      const scrollBefore = await detail.evaluate((el) => el.scrollTop);
      await openHeaders();
      for (let index = 0; index < 22; index++) await addHeader.click();
      const body = dialog.locator("[data-slot=scroll-area-viewport]");
      const footer = dialog.locator("[data-slot=dialog-footer]");
      await dialog.locator("[data-slot=scroll-area-thumb]").waitFor();
      assert.equal(await body.evaluate((el) => getComputedStyle(el).scrollbarWidth), "none");
      assert.ok(await body.evaluate((el) => el.scrollHeight > el.clientHeight));
      const footerBeforeScroll = await footer.boundingBox();
      await body.evaluate((el) => {
        el.scrollTop = 0;
      });
      const bodyBox = await body.boundingBox();
      await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
      await page.mouse.wheel(0, 400);
      await page.waitForFunction(
        () => document.querySelector("[data-slot=scroll-area-viewport]").scrollTop > 0,
      );
      assert.deepEqual(await footer.boundingBox(), footerBeforeScroll);
      await dialog.getByRole("button", { name: cancel, exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-haspopup") === "dialog",
      );
      assert.equal(await headerControl.evaluate((el) => document.activeElement === el), true);
      assert.equal(await detail.evaluate((el) => el.scrollTop), scrollBefore);
      await openHeaders();
      assert.equal(await names.count(), 0, "closing discards unsaved rows");
      await addHeader.click();
      const row = dialog.locator("[data-slot=card]");
      assert.equal(await row.locator('[data-slot="label"]').count(), 2);
      assert.equal(await row.locator('[data-slot="input"]').count(), 2);
      assert.equal(await row.getByRole("button", { name: remove, exact: true }).isVisible(), true);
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
      await dialog.waitFor({ state: "detached" });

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
      await openConnection();
      await openHeaders();
      assert.deepEqual(
        await values.all().then((rows) => Promise.all(rows.map((row) => row.inputValue()))),
        ["fixture-client/1.0", "enabled"],
      );
      await values.first().fill("fixture-client/2.0");
      await removeHeaders.last().click();
      await saveHeaders.click();
      await waitForHeaders({ "User-Agent": "fixture-client/2.0" });
      await dialog.waitFor({ state: "detached" });
      await openHeaders();
      await removeHeaders.first().click();
      await saveHeaders.click();
      await waitForHeaders({});
      await page.close();
    }
  },
);
