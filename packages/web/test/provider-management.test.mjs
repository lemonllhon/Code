import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "one global policy saves, restores and covers all providers without touching their configuration",
  { timeout: 180000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/provider-management.html`);
    const management = page.getByTestId("provider-management");
    await management.waitFor();
    const before = await page.evaluate(() => window.__providerManagement.view());
    const control = page.getByTestId("global-privacy-control");
    const toggle = control.getByRole("switch");
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    await page.waitForFunction(
      () => window.__providerManagement.settings().privacyProtectionEnabled === true,
    );
    await page.getByRole("button", { name: "全局上下文与隐私", exact: true }).click();
    const global = page.getByRole("dialog", { name: "全局上下文与隐私", exact: true });
    const history = global.getByTestId("global-context-history");
    await history.getByText("oauth:fixture · builtin-a", { exact: true }).waitFor();
    await history.getByText("test · builtin-a", { exact: true }).waitFor();
    const untouched = await page.evaluate(() => window.__providerManagement.settings());
    await history.getByRole("combobox", { name: "选择会话", exact: true }).click();
    await page.getByRole("option", { name: "fixture-context-session", exact: true }).click();
    assert.deepEqual(
      await page.evaluate(() => window.__providerManagement.settings()),
      untouched,
      "trend filters do not change settings",
    );
    await global.getByRole("tab", { name: "上下文压缩", exact: true }).click();
    let editor = global.getByTestId("provider-policy-editor");
    await editor.getByRole("combobox", { name: "工作预算", exact: true }).click();
    await page.getByRole("option", { name: "自定义 Token", exact: true }).click();
    await editor.getByRole("textbox", { name: "目标 Token", exact: true }).fill("96000");
    await editor.getByRole("button", { name: "保存设置", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.__providerManagement.settings().providerExecutionPolicy?.context?.targetTokens ===
        96000,
    );
    await global.getByRole("tab", { name: "专属脱敏", exact: true }).click();
    editor = global.getByTestId("provider-policy-editor");
    await editor.getByRole("switch", { name: "电子邮箱", exact: true }).click();
    await editor.getByRole("button", { name: "高级规则", exact: true }).click();
    await editor.getByLabel("自定义词（每行一项）", { exact: true }).fill("fixture-project");
    await editor.getByRole("button", { name: "本地预览", exact: true }).click();
    const reads = await page.evaluate(() => window.__providerManagement.reads());
    await editor
      .getByRole("textbox", { name: "在此输入合成示例，内容只用于本地预览", exact: true })
      .fill(
        "api_key=sk-fixture-0123456789abcdefghijklmnop fixture-project private@example.invalid",
      );
    await editor.getByRole("button", { name: "预览", exact: true }).click();
    const preview = await editor
      .getByRole("textbox", { name: "预览结果", exact: true })
      .inputValue();
    for (const v of ["sk-fixture", "fixture-project", "private@example"])
      assert.ok(!preview.includes(v));
    assert.equal(
      await page.evaluate(() => window.__providerManagement.reads()),
      reads,
      "preview makes no service request",
    );
    await editor.getByRole("button", { name: "保存设置", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.__providerManagement.settings().providerExecutionPolicy?.privacy?.emails === true,
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        .context.targetTokens,
      96000,
      "privacy save preserves global compression",
    );
    assert.deepEqual(
      await page.evaluate(() => window.__providerManagement.view()),
      before,
      "all provider models and credentials stay in their original owner",
    );
    await page.keyboard.press("Escape");
    await global.waitFor({ state: "detached" });
    await management.getByRole("tab", { name: "上下文与隐私", exact: true }).click();
    assert.equal(
      await management.getByTestId("provider-policy-editor").count(),
      0,
      "provider detail exposes no local policy editor",
    );
    await mkdir(".tmp/provider-management", { recursive: true });
    await page.screenshot({ path: ".tmp/provider-management/policy-desktop.png" });
    await page.reload();
    await management.waitFor();
    const recovered = await page.evaluate(() => window.__providerManagement.settings());
    assert.equal(recovered.privacyProtectionEnabled, true);
    assert.equal(recovered.providerExecutionPolicy.context.targetTokens, 96000);
    assert.deepEqual(recovered.providerExecutionPolicy.privacy.words, ["fixture-project"]);
    await page.getByRole("button", { name: "全局上下文与隐私", exact: true }).click();
    await global.getByRole("tab", { name: "上下文压缩", exact: true }).click();
    await page.evaluate(() => window.__providerManagement.switchSettingsHost());
    const target = global.getByRole("textbox", { name: "目标 Token", exact: true });
    await page.waitForFunction(
      () => document.querySelector('input[aria-label="目标 Token"]')?.value === "64000",
    );
    await target.fill("128000");
    await page.evaluate(() => window.__providerManagement.switchSettingsHost());
    await page.waitForFunction(
      () => document.querySelector('input[aria-label="目标 Token"]')?.value === "96000",
    );
    await global.getByRole("button", { name: "保存设置", exact: true }).click();
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        .context.targetTokens,
      96000,
      "cached Host restores its own draft before a save",
    );
  },
);

test(
  "compact management supports mobile selection, keyboard tabs, both locales and every theme at large font",
  { timeout: 180000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    for (const [index, theme] of [
      "zai-dark",
      "zai-light",
      "sepia-light",
      "midnight-blue",
      "forest-dark",
      "cinnabar",
      "inkpurple",
    ].entries()) {
      const mobile = index % 2 === 0;
      await page.setViewportSize({ width: mobile ? 320 : 1280, height: mobile ? 740 : 900 });
      const english = index % 2 === 1;
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/provider-management.html?theme=${theme}&locale=${english ? "en-US" : "zh-CN"}&font=20`,
      );
      const management = page.getByTestId("provider-management");
      await management.waitFor();
      if (mobile) {
        const selector = page.getByRole("combobox", { name: "供应商", exact: true });
        await selector.click();
        await page.getByRole("option", { name: "Test Provider", exact: true }).click();
      }
      const tabs = management.getByRole("tablist", {
        name: english ? "Provider" : "供应商",
        exact: true,
      });
      await tabs.getByRole("tab", { name: english ? "Overview" : "概览", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-selected") === "true",
      );
      await tabs
        .getByRole("tab", { name: english ? "Context & privacy" : "上下文与隐私", exact: true })
        .click();
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${theme}: page width`,
      );
      assert.ok(
        await page
          .locator("[data-model-provider-detail-scroll]")
          .evaluate((v) => v.scrollWidth <= v.clientWidth),
        `${theme}: detail width`,
      );
      assert.equal(
        await management
          .locator(
            "select:not([aria-hidden=true]):visible,input[type=checkbox]:not([aria-hidden=true]):visible,input[type=range]:not([aria-hidden=true]):visible",
          )
          .count(),
        0,
        "use shared component controls; primitive hidden form fields are allowed",
      );
      assert.ok(
        !(await management.innerText()).includes("settings.providerManagement."),
        "all visible labels are localized",
      );
      await page
        .getByRole("button", {
          name: english ? "Global context & privacy" : "全局上下文与隐私",
          exact: true,
        })
        .first()
        .click();
      const global = page.getByRole("dialog", {
        name: english ? "Global context & privacy" : "全局上下文与隐私",
        exact: true,
      });
      await global
        .getByRole("tab", { name: english ? "Private masking" : "专属脱敏", exact: true })
        .click();
      await global
        .getByRole("button", { name: english ? "Advanced rules" : "高级规则", exact: true })
        .click();
      assert.ok(
        await global.evaluate((v) => v.scrollWidth <= v.clientWidth),
        theme + ": global panel width",
      );
      assert.ok(!(await global.innerText()).includes("settings.providerManagement."));
      if (mobile) {
        await mkdir(".tmp/provider-management", { recursive: true });
        await page.screenshot({ path: `.tmp/provider-management/policy-${theme}-mobile.png` });
      }
    }
  },
);
