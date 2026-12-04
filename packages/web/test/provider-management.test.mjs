import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "provider-scoped policy saves inline while global policy stays global",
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
    const providerId = await management.getAttribute("data-provider-id");
    assert.ok(providerId);
    const control = page.getByTestId("global-privacy-control");
    const toggle = control.getByRole("switch");
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await toggle.click();
    await page.waitForFunction(
      () => window.__providerManagement.settings().privacyProtectionEnabled === true,
    );

    // 供应商详情只展示当前供应商，不打开全局弹框。
    await management.getByRole("tab", { name: "上下文与隐私", exact: true }).click();
    const panel = management.getByTestId("provider-policy-panel");
    await panel.waitFor();
    const providerHistory = panel.getByTestId("provider-context-history");
    await providerHistory.getByText("test · builtin-a", { exact: true }).first().waitFor();
    assert.equal(
      await providerHistory.getByText("oauth:fixture · builtin-a", { exact: true }).count(),
      0,
      "provider trend only observes this provider",
    );
    assert.equal(
      await providerHistory.getByRole("combobox", { name: "供应商", exact: true }).count(),
      0,
      "provider trend has no provider filter",
    );
    assert.equal(
      await page.getByRole("dialog", { name: "全局上下文与隐私", exact: true }).count(),
      0,
      "provider detail does not open the global dialog",
    );

    // 供应商压缩写入自己的覆盖，不修改全局分组。
    const contextSection = panel.getByTestId("provider-policy-context");
    await contextSection.getByRole("button", { name: "自定义此供应商", exact: true }).click();
    let editor = contextSection.getByTestId("provider-policy-editor");
    await editor.getByRole("combobox", { name: "工作预算", exact: true }).click();
    await page.getByRole("option", { name: "自定义 Token", exact: true }).click();
    await editor.getByRole("textbox", { name: "目标 Token", exact: true }).fill("96000");
    await editor.getByRole("button", { name: "保存设置", exact: true }).click();
    await page.waitForFunction(
      (id) =>
        window.__providerManagement.settings().providerExecutionPolicy?.providers?.[id]?.context
          ?.targetTokens === 96000,
      providerId,
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        ?.context?.targetTokens,
      undefined,
      "provider customization does not write the global context",
    );

    // 供应商脱敏同样独立；本地预览不发起服务请求。
    const privacySection = panel.getByTestId("provider-policy-privacy");
    await privacySection.getByRole("button", { name: "自定义此供应商", exact: true }).click();
    editor = privacySection.getByTestId("provider-policy-editor");
    await editor.getByRole("switch", { name: "电子邮箱", exact: true }).click();
    await editor.getByRole("combobox", { name: "媒体外发", exact: true }).click();
    await page.getByRole("option", { name: "允许原媒体（默认）", exact: true }).click();
    await editor.getByRole("button", { name: "高级规则", exact: true }).click();
    await editor.getByLabel("自定义词（每行一项）", { exact: true }).fill("fixture-project");
    const reads = await page.evaluate(() => window.__providerManagement.reads());
    await editor.getByRole("button", { name: "本地预览", exact: true }).click();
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
      (id) =>
        window.__providerManagement.settings().providerExecutionPolicy?.providers?.[id]?.privacy
          ?.emails === true,
      providerId,
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        ?.privacy?.emails,
      undefined,
      "provider customization does not write the global privacy",
    );

    // 恢复继承只删除当前分组，保留另一分组覆盖。
    await contextSection.getByRole("button", { name: "恢复继承全局", exact: true }).click();
    await page.waitForFunction(
      (id) =>
        window.__providerManagement.settings().providerExecutionPolicy?.providers?.[id]?.context ===
        undefined,
      providerId,
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        ?.providers?.[providerId]?.privacy?.emails,
      true,
      "privacy override survives context restore",
    );

    // 全局入口仍只写全局分组，并保留供应商覆盖。
    await page.getByRole("button", { name: "全局上下文与隐私", exact: true }).click();
    const global = page.getByRole("dialog", { name: "全局上下文与隐私", exact: true });
    const history = global.getByTestId("global-context-history");
    await history.getByText("oauth:fixture · builtin-a", { exact: true }).waitFor();
    await history.getByText("test · builtin-a", { exact: true }).waitFor();
    const untouched = await page.evaluate(() => window.__providerManagement.settings());
    await history.getByRole("combobox", { name: "选择会话", exact: true }).click();
    await page.locator('[role="option"][data-session-id="fixture-context-session"]').click();
    assert.deepEqual(
      await page.evaluate(() => window.__providerManagement.settings()),
      untouched,
      "trend filters do not change settings",
    );
    await global.getByRole("tab", { name: "上下文压缩", exact: true }).click();
    let globalEditor = global.getByTestId("provider-policy-editor");
    await globalEditor.getByRole("combobox", { name: "工作预算", exact: true }).click();
    await page.getByRole("option", { name: "自定义 Token", exact: true }).click();
    await globalEditor.getByRole("textbox", { name: "目标 Token", exact: true }).fill("96000");
    await globalEditor.getByRole("button", { name: "保存设置", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.__providerManagement.settings().providerExecutionPolicy?.context?.targetTokens ===
        96000,
    );
    await global.getByRole("tab", { name: "脱敏", exact: true }).click();
    globalEditor = global.getByTestId("provider-policy-editor");
    await globalEditor.getByRole("switch", { name: "电子邮箱", exact: true }).click();
    await globalEditor.getByRole("combobox", { name: "媒体外发", exact: true }).click();
    await page.getByRole("option", { name: "仅发送提取提示", exact: true }).focus();
    await page.keyboard.press("Enter");
    await globalEditor.getByRole("button", { name: "保存设置", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.__providerManagement.settings().providerExecutionPolicy?.privacy?.emails === true,
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        .privacy.media,
      "guide",
      "keyboard selects global extraction guidance",
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        .providers[providerId].privacy.media,
      "allow",
      "provider explicitly retains media permission",
    );
    assert.equal(
      (await page.evaluate(() => window.__providerManagement.settings())).providerExecutionPolicy
        ?.providers?.[providerId]?.privacy?.emails,
      true,
      "global save preserves provider overrides",
    );
    assert.deepEqual(
      await page.evaluate(() => window.__providerManagement.view()),
      before,
      "all provider models and credentials stay in their original owner",
    );
    await page.keyboard.press("Escape");
    await global.waitFor({ state: "detached" });
    await mkdir(".tmp/provider-management", { recursive: true });
    await page.screenshot({ path: ".tmp/provider-management/policy-desktop.png" });

    await page.reload();
    await management.waitFor();
    const recovered = await page.evaluate(() => window.__providerManagement.settings());
    assert.equal(recovered.privacyProtectionEnabled, true);
    assert.equal(recovered.providerExecutionPolicy.context.targetTokens, 96000);
    assert.equal(recovered.providerExecutionPolicy.privacy.media, "guide");
    assert.equal(recovered.providerExecutionPolicy.providers[providerId].privacy.media, "allow");
    assert.equal(recovered.providerExecutionPolicy.providers[providerId].privacy.emails, true);

    // 缓存 Host 的全局草稿隔离仍由原全局面板承担。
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
    await page.keyboard.press("Escape");
    await global.waitFor({ state: "detached" });

    // 删除供应商时，其策略覆盖经同一设置写队列清理。
    // 重载后详情回到「概览」，而头部（含删除入口）只挂在 forceMount 的「连接」面板里。
    await management.getByRole("tab", { name: "连接", exact: true }).click();
    const detailScroll = page.locator("[data-model-provider-detail-scroll]");
    await detailScroll.getByTestId("model-provider-header").waitFor();
    await detailScroll.getByTestId("model-provider-actions-button").click();
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    // 确认按钮的可访问名含 Enter 快捷键符号，按稳定 testid 定位。
    await page.getByTestId("confirm-dialog-confirm").click();
    await page.waitForFunction(
      (id) =>
        window.__providerManagement.settings().providerExecutionPolicy?.providers?.[id] ===
        undefined,
      providerId,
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
      const dots = management.locator('[data-slot="chart"] .recharts-line-dots circle');
      await dots.first().waitFor({ state: "attached" });
      const colors = await dots.evaluateAll((values) =>
        values.map((v) => ({
          fill: getComputedStyle(v).fill,
          opacity: getComputedStyle(v).strokeOpacity,
        })),
      );
      assert.ok(
        colors.every(
          (v) => v.fill !== "rgb(255, 255, 255)" && v.fill !== "none" && v.opacity === "1",
        ),
        `${theme}: independent sample colors stay visible`,
      );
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
      await global.getByRole("tab", { name: english ? "Masking" : "脱敏", exact: true }).click();
      const media = global.getByRole("combobox", {
        name: english ? "Media sharing" : "媒体外发",
        exact: true,
      });
      await media.click();
      await page
        .getByRole("option", { name: english ? "Block media" : "阻止媒体发送", exact: true })
        .click();
      await global
        .getByRole("button", { name: english ? "Save settings" : "保存设置", exact: true })
        .click();
      await page.waitForFunction(
        () =>
          window.__providerManagement.settings().providerExecutionPolicy?.privacy?.media ===
          "block",
      );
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
        await media.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `.tmp/provider-management/policy-${theme}-mobile.png` });
      }
    }
  },
);

test(
  "provider management shows API key balance cards, unsupported notice, and read-only routing diagnostics on desktop and mobile",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, [], diagnostics()));

    const url = (q) => `http://127.0.0.1:${port}/test/fixtures/provider-management.html?${q}`;
    const management = page.getByTestId("provider-management");
    await page.goto(url("theme=zai-dark&locale=zh-CN&apiQuota=supported"));
    await management.waitFor();
    const quotaBox = management.getByTestId("api-provider-quota");
    await quotaBox.getByTestId("api-quota-key-1").waitFor();
    await quotaBox.getByText("43.5 CNY").waitFor();
    await page.getByTestId("provider-nav-quota-test").waitFor();
    assert.match(await page.getByTestId("provider-nav-quota-test").innerText(), /¥43\.5/);
    await quotaBox.getByTestId("api-quota-refresh").click();
    await quotaBox.getByText("44.5 CNY").waitFor();
    assert.match(await page.getByTestId("provider-nav-quota-test").innerText(), /¥44\.5/);
    await management.getByRole("tab", { name: "诊断", exact: true }).click();
    await management
      .getByTestId("provider-routing-diagnostics")
      .getByText("连接调度状态")
      .waitFor();
    assert.ok(!(await management.innerText()).includes("settings.providerManagement."));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(url("theme=zai-light&locale=en-US&apiQuota=unsupported"));
    await management.waitFor();
    await page.getByRole("combobox", { name: "Provider", exact: true }).click();
    await page.getByRole("option", { name: "Test Provider", exact: true }).click();
    await management
      .getByTestId("api-provider-quota")
      .getByText(/does not expose a public balance endpoint/i)
      .waitFor();
    await management.getByRole("tab", { name: "Diagnostics", exact: true }).click();
    await management.getByTestId("provider-routing-diagnostics").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(!(await management.innerText()).includes("settings.providerManagement."));
  },
);
