import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("无 Git 的工作区可编辑草稿，当前目标的真实读取失败可重试", { timeout: 180000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [390, 1280])
    for (const english of [false, true]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/missing-git.html${english ? "?english" : ""}`,
      );
      const modelGitError = english
        ? "Model configuration could not be loaded because Git is unavailable on this host."
        : "当前主机的 Git 不可用，模型配置读取失败。";
      const generic = english ? "Model configuration failed to load." : "模型配置加载失败。";
      const alert = page.getByRole("alert");
      const draft = page.getByRole("textbox", { name: "Draft" });
      await draft.fill("fixture draft remains editable");
      assert.equal(await alert.count(), 0);
      assert.equal(await page.getByText(generic, { exact: true }).count(), 0);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      const scenario = async (value) => {
        await page.evaluate((next) => window.__missingGitFixture.scenario(next), value);
      };
      const status = page.getByTestId("git-status");
      for (const value of ["loading", "unread", "stale", "old-path"]) {
        await scenario(value);
        await status.getByText("unknown", { exact: true }).waitFor();
        assert.equal(await alert.count(), 0);
      }
      for (const value of ["unavailable", "retrying"]) {
        await scenario(value);
        await status.getByText("error", { exact: true }).waitFor();
        assert.equal(await alert.count(), 0);
      }
      await scenario("present");
      await status.getByText("available", { exact: true }).waitFor();
      await scenario("refreshing");
      await status.getByText("available", { exact: true }).waitFor();
      await scenario("missing");
      await status.getByText("missing", { exact: true }).waitFor();
      assert.equal(await alert.count(), 0);

      await scenario("model-git");
      const retry = page.getByRole("button", { name: english ? "Retry" : "重试", exact: true });
      await retry.waitFor();
      assert.equal(await alert.count(), 1);
      await alert.getByText(modelGitError, { exact: true }).waitFor();
      assert.equal(await page.getByText(generic, { exact: true }).count(), 0);
      await page.evaluate(() => {
        window.__missingGitFixture.recovered = true;
      });
      await retry.click();
      await page.getByTestId("model-status").getByText("ready", { exact: true }).waitFor();
      await alert.waitFor({ state: "detached" });

      for (const value of ["model-other", "model-message-only"]) {
        await scenario(value);
        await page.getByText(generic, { exact: true }).waitFor();
        assert.equal(await page.getByText(modelGitError, { exact: true }).count(), 0);
      }
      assert.deepEqual(errors, []);
      assert.equal(await draft.inputValue(), "fixture draft remains editable");
      await page.close();
    }
});
