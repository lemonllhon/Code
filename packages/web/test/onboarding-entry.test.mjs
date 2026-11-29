import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("首次四步顺序保持，设置重开提供开始、迁移和重新引导", { timeout: 120000 }, async (t) => {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  for (const [width, english] of [
    [1280, false],
    [390, true],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(30000);
    const url = `http://127.0.0.1:${port}/test/fixtures/onboarding-entry.html?${english ? "english&" : ""}`;
    const start = english ? "Start LCode" : "开始使用 LCode";
    const migrate = english ? "Migration Guide" : "数据迁移向导";
    const guide = english ? "Restart onboarding" : "重新进行引导";
    const open = english ? "Open onboarding" : "打开引导";
    const welcome = page.getByTestId("onboarding-welcome");
    const facts = () => page.evaluate(() => window.__onboardingEntry);
    const assertNoWrites = async () => {
      const state = await facts();
      assert.equal(state.settingsWrites, 0);
      assert.equal(state.records, 0);
      assert.equal(state.imports, 0);
    };
    try {
      await page.goto(`${url}first`, { waitUntil: "commit" });
      await page.getByTestId("onboarding-page").waitFor();
      assert.equal(await welcome.count(), 0, "首次仍直接进入四步引导");
      await assertNoWrites();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: open, exact: true }).waitFor();
      await assertNoWrites();

      for (const finish of ["plain", "migration", "skip"]) {
        await page.goto(`${url}first`, { waitUntil: "commit" });
        const headings = english
          ? [
              "What do you do?",
              "Choose your UI mode",
              "Personalize your work assistant",
              "Execution and review for new sessions",
            ]
          : [
              "你的主要工作方向是？",
              "选择适合你的 UI 模式",
              "选择你的工作助手偏好",
              "新会话的执行与审核",
            ];
        for (let step = 0; step < headings.length; step++) {
          await page.getByRole("heading", { name: headings[step], exact: true }).waitFor();
          assert.equal(await page.getByRole("dialog").count(), 0, "四步结束前不显示迁移");
          await assertNoWrites();
          if (step === 2 && finish !== "plain") {
            await page
              .getByRole("checkbox", {
                name: english ? /Migrate conversations/ : /迁移会话数据/,
              })
              .check();
          }
          await page
            .getByRole("button", {
              name:
                step < 3
                  ? english
                    ? "Next"
                    : "下一步"
                  : finish === "skip"
                    ? english
                      ? "Skip"
                      : "跳过"
                    : english
                      ? "Get started"
                      : "开始使用",
              exact: true,
            })
            .click();
        }
        await page.getByTestId("onboarding-page").waitFor({ state: "detached" });
        await page.waitForFunction(() => window.__onboardingEntry.records === 1);
        assert.equal((await facts()).settingsWrites, 1, "仅原提交边界保存一次");
        if (finish === "migration") {
          await page.getByTestId("session-migration-source").waitFor();
        } else {
          await page.getByRole("button", { name: open, exact: true }).waitFor();
          assert.equal(await page.getByRole("dialog").count(), 0);
        }
      }

      await page.goto(url, { waitUntil: "commit" });
      const entry = page.getByRole("button", { name: open, exact: true });
      await entry.click();
      await welcome.waitFor();
      assert.equal(await welcome.getByRole("button").count(), 3);
      assert.equal(await page.getByRole("dialog").count(), 1);
      await welcome.getByRole("button", { name: start, exact: true }).focus();
      await page.keyboard.press("Enter");
      await welcome.waitFor({ state: "detached" });
      await assertNoWrites();
      assert.equal((await facts()).telemetry.includes("onboarding_expose"), false);

      // 两个设置入口都进入同一欢迎页；不经偏好页也能反复打开迁移向导。
      const nav = page.getByRole("navigation");
      await nav.getByRole("button", { name: english ? "Onboard" : "引导", exact: true }).click();
      await welcome.getByRole("button", { name: migrate, exact: true }).click();
      await page.getByTestId("session-migration-source").waitFor();
      await page.getByRole("button", { name: english ? "Back" : "上一步", exact: true }).click();
      await welcome.waitFor();
      assert.equal(await welcome.getByRole("button").count(), 3);
      await welcome.getByRole("button", { name: migrate, exact: true }).click();
      await page.getByTestId("session-migration-source").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      assert.equal((await facts()).telemetry.includes("onboarding_expose"), false);
      await entry.click();
      await welcome.getByRole("button", { name: guide, exact: true }).click();
      await page.getByTestId("onboarding-page").waitFor();
      assert.equal(await page.getByRole("dialog").count(), 0);
      await page.keyboard.press("Escape");
      await entry.click();
      await welcome.waitFor();
      assert.equal(await welcome.getByRole("button").count(), 3);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      await assertNoWrites();
      await mkdir(".artifacts/onboarding-entry", { recursive: true });
      // 等待真实入场动画完成再核对外观，避免把半透明过渡帧当成最终弹窗。
      await page.getByRole("dialog").evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
      await page.screenshot({
        path: `.artifacts/onboarding-entry/welcome-${width}.png`,
        animations: "disabled",
      });
      assert.deepEqual(errors, [], diagnostics());

      await page.goto(`${url}web&empty`, { waitUntil: "commit" });
      await page.getByRole("button", { name: open, exact: true }).click();
      await welcome.getByRole("button", { name: migrate, exact: true }).click();
      await page.getByTestId("session-migration-source").waitFor();
      assert.equal((await facts()).scans, 0, "Web cannot scan local history");
      await assertNoWrites();

      await page.goto(`${url}empty`, { waitUntil: "commit" });
      await page.getByRole("button", { name: open, exact: true }).click();
      await welcome.getByRole("button", { name: migrate, exact: true }).click();
      await page.getByTestId("session-migration-source").waitFor();
      await page.waitForFunction(() => window.__onboardingEntry.scans === 1);
      await assertNoWrites();

      await page.goto(`${url}hold`, { waitUntil: "commit" });
      await page.getByRole("button", { name: open, exact: true }).click();
      await page.waitForFunction(() => window.__onboardingEntry.detectCalls === 1);
      await welcome.getByRole("button", { name: start, exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.evaluate(() => window.__onboardingEntry.releaseDetections());
      await page.waitForFunction(() => window.__onboardingEntry.detectCompleted === 1);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      assert.equal(
        await page.getByRole("dialog").count(),
        0,
        "迟到的检测不得重新打开已关闭的欢迎页",
      );
      await page.getByRole("button", { name: open, exact: true }).click();
      await page.waitForFunction(() => window.__onboardingEntry.detectCalls === 2);
      await page.evaluate(() => window.__onboardingEntry.releaseDetections());
      await welcome.waitFor();
      assert.equal(await welcome.getByRole("button").count(), 3);
      await assertNoWrites();
      assert.deepEqual(errors, [], diagnostics());
    } finally {
      await page.close();
    }
  }
});

test("设置标题在桌面和手机随用户字号同步缩放", { timeout: 180000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/onboarding-entry.html`, {
    waitUntil: "commit",
  });
  const sectionTitle = page.locator("h2:visible").first();
  await sectionTitle.waitFor({ timeout: 90000 });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const sizes = await sectionTitle.evaluate((heading) => {
      const root = document.documentElement.style;
      const previous = root.getPropertyValue("--ui-font-size");
      const computed = [14, 20].map((size) => {
        root.setProperty("--ui-font-size", `${size}px`);
        return Number.parseFloat(getComputedStyle(heading).fontSize);
      });
      root.setProperty("--ui-font-size", previous);
      return computed;
    });
    assert.deepEqual(sizes, [18, 24]);
  }
});
