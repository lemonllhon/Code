import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function verifyCheckoutErrors(page, locale) {
  const zh = locale === "zh-CN";
  const missing = zh
    ? "未找到 Git 工作树。请检查项目目录后重试。"
    : "Git working tree not found. Check the project directory and try again.";
  const unavailable = zh
    ? "暂时无法核实 Git 分支或提交。请检查 Git 和项目目录后重试。"
    : "Unable to verify the Git branch or commit. Check Git and the project directory, then try again.";
  const banner = page.locator("[data-error-code]");
  const switchBack = banner.getByTestId("chat-error-switch-back-branch");
  const adopt = banner.getByTestId("chat-error-adopt-source-checkout");
  for (const [state, code, message] of [
    ["missing", "SOURCE_CHECKOUT_MISSING", missing],
    ["unavailable", "SOURCE_CHECKOUT_UNAVAILABLE", unavailable],
    ["legacy", "UNKNOWN", unavailable],
  ]) {
    await page.getByTestId(`state-checkout-${state}`).click();
    const summary = page.locator(`[data-error-code="${code}"]`).getByText(message, { exact: true });
    await summary.waitFor();
    assert.ok(await summary.evaluate((node) => node.scrollWidth <= node.clientWidth));
    assert.equal(await switchBack.count(), 0);
    assert.equal(await adopt.count(), 0);
    await banner.screenshot({ path: `.tmp/routing-recovery-ui/${locale}-checkout-${state}.png` });
    await banner.getByRole("button", { name: zh ? "展开详情" : "Show details" }).click();
    const dialog = page.getByRole("dialog");
    const detail = await dialog.locator("pre").textContent();
    assert.doesNotMatch(detail, /Turn execution failed/u);
    if (state === "missing") assert.equal(detail, "Git worktree not found.\nexit=128");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await banner.getByRole("button", { name: zh ? "复制" : "Copy", exact: true }).click();
    const copied = page.getByTestId("copied-error");
    await copied.getByText(detail, { exact: false }).waitFor({ state: "attached" });
    assert.doesNotMatch(await copied.textContent(), /Turn execution failed/u);
  }

  await page.getByTestId("state-checkout-changed").click();
  await banner
    .getByText(
      zh
        ? "当前目录的 Git 分支已从「main」切换为「feat/login」，本会话此前在「main」上执行。"
        : "Git checkout changed from “main” to “feat/login”. This session was using “main”.",
      { exact: true },
    )
    .waitFor();
  await banner.screenshot({ path: `.tmp/routing-recovery-ui/${locale}-checkout-changed.png` });
  await switchBack.click();
  const recovery = page.getByTestId("checkout-recovery");
  assert.equal(await recovery.textContent(), "switch:main");
  await adopt.click();
  assert.equal(await recovery.textContent(), "adopt");
  await page.getByTestId("state-checkout-detached").click();
  await banner.getByText(/detached HEAD 0123456789ab/u).waitFor();
  assert.equal(await switchBack.count(), 0);
  await adopt.waitFor();
}

for (const [width, locale, theme] of [
  [1280, "zh-CN", "dark"],
  [390, "en-US", "light"],
])
  test(
    `SR-07 routing recovery errors, details and copy (${width}, ${locale})`,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(8000);
      // 首次加载需要 Vite 编译完整共享工具栏；交互断言仍保持原 8 秒边界。
      page.setDefaultNavigationTimeout(30000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/routing-recovery-error.html?locale=${locale}&theme=${theme}&retryReason=fault.network.unreachable`,
      );
      const banner = page.locator('[data-error-code="MODEL_REQUEST_FAILED"]');
      const retry = page.getByTestId("model-retry-progress");
      await retry
        .getByText(locale === "zh-CN" ? "服务不可达 · 5/10" : "Service unreachable · 5/10", {
          exact: true,
        })
        .waitFor();
      const phrases =
        locale === "zh-CN"
          ? {
              cooling: "连接暂时冷却",
              probing: "连接正在恢复探测",
              uncertain: "上次请求的结束状态尚未确认",
              exhausted: "本次自动重试已结束",
              legacy: "连接路由暂不可用",
              busy: "当前连接正在处理其他请求",
              binding: "当前会话绑定的账号连接已不可用",
              quota: "当前连接暂无可用配额",
              "bound-quota": "本次请求绑定的账号配额已用尽",
              dispatch: "本次请求是否已发出尚未确认",
            }
          : {
              cooling: "The connection is cooling down",
              probing: "The connection is being tested for recovery",
              uncertain: "The previous request has not been confirmed as ended",
              exhausted: "Automatic retries have ended",
              legacy: "The connection route is temporarily unavailable",
              busy: "The connection is handling another request",
              binding: "The account connection bound to this conversation is unavailable",
              quota: "The connection has no available quota",
              "bound-quota": "The account tied to this request has run out of quota",
              dispatch: "Request dispatch has not been confirmed",
            };
      for (const state of [
        "cooling",
        "probing",
        "uncertain",
        "exhausted",
        "legacy",
        "busy",
        "binding",
        "quota",
        "bound-quota",
        "dispatch",
      ]) {
        await page.getByTestId(`state-${state}`).click();
        await banner.getByText(phrases[state], { exact: false }).waitFor();
        assert.ok(
          await banner
            .getByText(phrases[state], { exact: false })
            .evaluate((node) => node.scrollWidth <= node.clientWidth),
          "routing state must remain readable on mobile",
        );
        assert.equal((await banner.textContent()).includes("Connection routing:"), false);
        if (state === "bound-quota") {
          const time = await page.evaluate(() => new Date(2000000000000).toLocaleString());
          assert.ok((await banner.textContent()).includes(time));
          await banner
            .getByRole("button", { name: locale === "zh-CN" ? "展开详情" : "Show details" })
            .click();
          const dialog = page.getByRole("dialog");
          const content = await dialog.textContent();
          assert.match(content, /scope=account/u);
          assert.match(content, /retryAt=2000000000000/u);
          assert.match(content, /dispatch=unsent/u);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
        }
        if (state === "uncertain" || state === "exhausted" || state === "binding") {
          await banner
            .getByRole("button", { name: locale === "zh-CN" ? "展开详情" : "Show details" })
            .click();
          const dialog = page.getByRole("dialog");
          await dialog.waitFor();
          const content = await dialog.textContent();
          if (state === "binding") {
            assert.ok(content.includes("code=binding-blocked"));
            assert.ok(content.includes("dispatch=unsent"));
            assert.ok(content.includes("retryDisposition=terminal"));
          } else
            assert.ok(
              content.includes(`recoveryState=${state === "exhausted" ? "cooling" : state}`),
            );
          assert.ok(content.includes("scope=model"));
          if (state === "exhausted") assert.ok(content.includes("retryDisposition=exhausted"));
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
        }
      }
      await page.getByTestId("state-uncertain").click();
      await banner
        .getByRole("button", { name: locale === "zh-CN" ? "复制" : "Copy", exact: true })
        .click();
      await page
        .getByTestId("copied-error")
        .getByText("recoveryState=uncertain", { exact: false })
        .waitFor({ state: "attached" });
      await mkdir(".tmp/routing-recovery-ui", { recursive: true });
      await page.screenshot({
        path: `.tmp/routing-recovery-ui/${width}-${locale}.png`,
        fullPage: true,
      });
      await page.getByTestId("state-429").click();
      await banner.getByText("Upstream HTTP 429", { exact: true }).waitFor();
      await page.getByTestId("state-boolean-thinking").click();
      await banner
        .getByText(
          locale === "zh-CN" ? "填入布尔 thinking 映射" : "Apply the Boolean thinking mapping",
          { exact: false },
        )
        .waitFor();
      await banner
        .getByRole("button", { name: locale === "zh-CN" ? "配置" : "Set", exact: true })
        .waitFor();
      for (const [state, message] of [
        ["other-invalid", "temperature must be a number"],
        ["other-protocol", "thinking must be boolean"],
      ]) {
        await page.getByTestId(`state-${state}`).click();
        await banner.getByText(message, { exact: true }).waitFor();
      }
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/routing-recovery-error.html?locale=${locale}&theme=${theme}&retryReason=fault.network.desktopModelEgress&retryAttempt=1`,
      );
      await page
        .getByTestId("model-retry-progress")
        .getByText(
          locale === "zh-CN"
            ? "桌面模型连接不可达 · 1/10"
            : "Desktop model connection unavailable · 1/10",
          { exact: true },
        )
        .waitFor();
      await page.getByTestId("state-missing-model").click();
      const missingModel = page.locator('[data-error-code="MODEL_CONFIG_MISSING"]');
      await missingModel
        .getByText(
          locale === "zh-CN"
            ? "当前没有可用模型。请配置自定义模型。"
            : "No model available. Set a custom model.",
          { exact: true },
        )
        .waitFor();
      assert.equal((await missingModel.textContent()).includes(phrases.cooling), false);
      await verifyCheckoutErrors(page, locale);
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    },
  );
