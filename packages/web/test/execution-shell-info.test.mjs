import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "execution Shell shows unknown then adopted local/remote facts on desktop and phone",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const width of [1280, 390]) {
      await t.test(
        `${width}px adopted Shell in ${width === 390 ? "Chinese light" : "English dark"}`,
        async () => {
          await page.setViewportSize({ width, height: 850 });
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/execution-shell-info.html${width === 390 ? "?zh" : ""}`,
          );
          await page.evaluate((mobile) => {
            document.documentElement.className = mobile ? "theme-zai-light" : "dark theme-zai-dark";
          }, width === 390);
          const trigger = page.getByTestId("execution-shell-info");
          await trigger.click();
          await page
            .getByText(
              width === 390
                ? "此会话尚未提供已采用的执行 Shell。"
                : "This conversation has not provided an adopted execution Shell.",
              {
                exact: true,
              },
            )
            .waitFor();
          await page.keyboard.press("Escape");
          await page.getByRole("button", { name: "Windows", exact: true }).click();
          await trigger.click();
          await page.getByText("C:/Shell Apps/中文/pwsh.exe", { exact: true }).waitFor();
          await page
            .getByText(width === 390 ? "来自用户设置" : "Selected in settings", { exact: true })
            .waitFor();
          await page.keyboard.press("Escape");
          await page.getByRole("button", { name: "Remote", exact: true }).click();
          await trigger.click();
          await page.getByText("/remote/Host Shell/bin/zsh", { exact: true }).waitFor();
          await page
            .getByText(width === 390 ? "自动选择" : "Automatically selected", { exact: true })
            .waitFor();
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
        },
      );
    }
    assert.deepEqual(errors, []);
  },
);
