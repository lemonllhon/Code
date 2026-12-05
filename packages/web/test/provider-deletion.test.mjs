import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "API provider header delete surfaces failure with retry, clears policy and default model, and skips unmount draft save",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (entry) => {
      if (entry.type() === "error" && !entry.text().includes("删除模型供应商失败")) {
        errors.push(entry.text());
      }
    });
    t.after(() => assert.deepEqual(errors, [], diagnostics()));

    await page.goto(`http://127.0.0.1:${port}/test/fixtures/provider-deletion.html`);
    const management = page.getByTestId("provider-management");
    await management.waitFor();
    assert.equal(await management.getAttribute("data-provider-id"), "api-custom");

    // 在「连接」页修改输入并在首次失败后保留待保存草稿，再从「概览」顶部删除入口删除。
    await management.getByRole("tab", { name: "连接", exact: true }).click();
    const baseUrlInput = page.getByTestId("model-provider-base-url-input");
    await baseUrlInput.waitFor();
    await baseUrlInput.fill("https://unsaved-draft.fixture.invalid/v1");
    await management.getByRole("tab", { name: "概览", exact: true }).click();

    // 注入一次删除失败，验证错误反馈条（而非静默吞错）及重试链路。
    await page.evaluate(() => window.__providerDeletion.failNextDelete("disk write denied"));
    await management.getByTestId("provider-management-delete-button").click();
    await page.getByTestId("confirm-dialog-confirm").click();

    const alert = page.locator('[data-provider-detail-feedback-state="failure"]');
    await alert.waitFor();
    assert.match(await alert.innerText(), /disk write denied/);
    assert.equal(await management.getAttribute("data-provider-id"), "api-custom");

    // 切回「连接」页输入未提交草稿（不触发 blur），通过快捷键直接点顶部删除确认后验证卸载 cleanup 不补保存。
    await management.getByRole("tab", { name: "连接", exact: true }).click();
    await baseUrlInput.evaluate((input) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, "https://must-not-resurrect.fixture.invalid/v1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const savesBeforeDeleteConfirm = await page.evaluate(
      () => window.__providerDeletion.saveCalls().length,
    );

    // 点击反馈条中的「重试」按钮再次确认删除，应彻底移除且不因卸载 cleanup 补保存草稿。
    await alert.getByRole("button", { name: "重试", exact: true }).click();
    await page.getByTestId("confirm-dialog-confirm").click();

    await page.waitForFunction(
      async () =>
        !(await window.__providerDeletion.view()).providers.some(
          (item) => item.providerId === "api-custom",
        ),
    );
    // 等待 React 卸载 cleanup 与潜在微任务完成，确认未复活草稿保存。
    await page.waitForTimeout(200);
    assert.equal(
      await page.evaluate(() => window.__providerDeletion.saveCalls().length),
      savesBeforeDeleteConfirm,
      "unmount cleanup must not commit dirty draft after confirmed delete",
    );
    assert.equal(
      (await page.evaluate(() => window.__providerDeletion.personalSnapshot()))
        .defaultModelSelection,
      undefined,
      "deleting default provider clears defaultModelSelection",
    );
    assert.equal(
      (await page.evaluate(() => window.__providerDeletion.settings())).providerExecutionPolicy
        ?.providers?.["api-custom"],
      undefined,
      "provider execution policy override is cleaned",
    );
  },
);

test(
  "OAuth provider header delete removes all accounts, personal overlay, policy, and unlocks proxy profile",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (entry) => {
      if (entry.type() === "error" && !entry.text().includes("删除模型供应商失败")) {
        errors.push(entry.text());
      }
    });
    t.after(() => assert.deepEqual(errors, [], diagnostics()));

    await page.goto(`http://127.0.0.1:${port}/test/fixtures/provider-deletion.html`);
    await page.getByRole("button", { name: "OpenAI Codex", exact: true }).click();
    const management = page.getByTestId("provider-management");
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="provider-management"]')
          ?.getAttribute("data-provider-id") === "oauth:codex",
    );

    // 直接在「概览」页点击顶部删除按钮，弹出 OAuth 专属删除提示。
    await management.getByTestId("provider-management-delete-button").click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /全部已登录账号/);
    await page.getByTestId("confirm-dialog-confirm").click();

    await page.waitForFunction(
      async () =>
        window.__providerDeletion.accounts().length === 0 &&
        !(await window.__providerDeletion.view()).providers.some(
          (item) => item.providerId === "oauth:codex",
        ),
    );
    assert.deepEqual(await page.evaluate(() => window.__providerDeletion.removeChannelCalls()), [
      "codex",
    ]);
    assert.equal(
      (await page.evaluate(() => window.__providerDeletion.settings())).providerExecutionPolicy
        ?.providers?.["oauth:codex"],
      undefined,
    );
    // 代理配置解除引用后可以正常删除，不再触发 PROXY_PROFILE_IN_USE。
    await page.evaluate(() => window.__providerDeletion.deleteProxyProfile("proxy-1"));
    assert.deepEqual(
      (await page.evaluate(() => window.__providerDeletion.personalSnapshot())).proxyProfiles,
      [],
    );
  },
);

test(
  "removing single OAuth accounts preserves remaining account and cleanly removes provider on last account without ghost overlay",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (entry) => {
      if (entry.type() === "error" && !entry.text().includes("删除模型供应商失败")) {
        errors.push(entry.text());
      }
    });
    t.after(() => assert.deepEqual(errors, [], diagnostics()));

    await page.goto(`http://127.0.0.1:${port}/test/fixtures/provider-deletion.html`);
    await page.getByRole("button", { name: "OpenAI Codex", exact: true }).click();
    const management = page.getByTestId("provider-management");
    await management.getByRole("tab", { name: "连接", exact: true }).click();
    await management.getByRole("tab", { name: "已登录账号", exact: true }).click();
    await page.getByTestId("oauth-account-acc-1").waitFor();
    await page.getByTestId("oauth-account-acc-2").waitFor();

    // 删除第 1 个账号：保留第 2 个账号与 OAuth 供应商覆盖。
    await page
      .getByTestId("oauth-account-acc-1")
      .getByRole("button", { name: "删除账号", exact: true })
      .click();
    await page.getByTestId("oauth-account-acc-1").waitFor({ state: "detached" });
    await page.getByTestId("oauth-account-acc-2").waitFor();
    assert.equal(
      (await page.evaluate(() => window.__providerDeletion.view())).providers.some(
        (item) => item.providerId === "oauth:codex",
      ),
      true,
    );

    // 删除最后一个账号：OAuth 供应商彻底消失（无损坏幽灵 oauth:codex 残留），代理配置解锁可删。
    await page
      .getByTestId("oauth-account-acc-2")
      .getByRole("button", { name: "删除账号", exact: true })
      .click();
    await page.waitForFunction(
      async () =>
        window.__providerDeletion.accounts().length === 0 &&
        !(await window.__providerDeletion.view()).providers.some(
          (item) => item.providerId === "oauth:codex",
        ),
    );
    await page.evaluate(() => window.__providerDeletion.deleteProxyProfile("proxy-1"));
    assert.deepEqual(
      (await page.evaluate(() => window.__providerDeletion.personalSnapshot())).proxyProfiles,
      [],
    );

    // 移动端 + 英文界面检查顶部删除按钮标签与无横向溢出。
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/provider-deletion.html?locale=en-US&theme=zai-light`,
    );
    await management.waitFor();
    const deleteBtn = management.getByRole("button", { name: "Delete provider", exact: true });
    await deleteBtn.waitFor();
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      "mobile viewport must not overflow horizontally",
    );
  },
);
