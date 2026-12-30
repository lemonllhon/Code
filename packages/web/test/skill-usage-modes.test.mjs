import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "skill mode control persists all four modes, keeps the explicit picker and distinguishes search from loading",
  { timeout: 120000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    for (const [width, english] of [
      [1280, false],
      [390, true],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: english });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      page.on("requestfailed", (request) =>
        errors.push(`${request.url()} ${request.failure()?.errorText}`),
      );
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/skill-usage-modes.html${english ? "?english" : ""}`,
      );
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      const trigger = page.getByRole("combobox", {
        name: english ? "Usage mode: sample" : "使用模式：sample",
      });
      await trigger.waitFor().catch(async (error) => {
        throw new Error(
          `${error.message}\n${errors.join("\n")}\n${await page.locator("body").innerText()}\n${diagnostics()}`,
        );
      });
      page.setDefaultTimeout(10000);
      const running = page.getByTestId("skill-looking");
      const search = page.getByTestId("skill-found");
      const load = page.getByTestId("skill-loaded");
      assert.match(await running.innerText(), english ? /Searching skills/ : /正在搜索技能/);
      assert.match(await search.innerText(), english ? /Search skills/ : /搜索技能/);
      assert.match(await search.innerText(), /edit videos/);
      assert.match(await load.innerText(), /video-editor/);
      assert.doesNotMatch(await load.innerText(), /Search skills|搜索技能/);
      const toggle = search.getByRole("button");
      await toggle.press("Enter");
      await search.getByText("video-editor — Edit local videos", { exact: true }).waitFor();
      await toggle.press("Enter");
      const modes = [
        ["auto", english ? "Automatic" : "自动使用"],
        ["on-demand", english ? "On demand" : "按需使用"],
        ["manual", english ? "Manual only" : "仅手动"],
        ["disabled", english ? "Disabled" : "停用"],
      ];
      await trigger.press("Enter");
      const options = page.getByRole("option");
      await options.first().waitFor();
      assert.equal(await options.count(), 4);
      for (const [i, [, label]] of modes.entries()) {
        assert.match(await options.nth(i).innerText(), new RegExp(label));
      }
      assert.match(await options.nth(1).innerText(), english ? /search/i : /搜索/);
      assert.ok(
        await page
          .getByRole("listbox")
          .evaluate((list) => list.scrollWidth <= list.clientWidth + 1),
      );
      if (process.env.LCODE_CHECK_SCREENSHOTS) {
        await mkdir(process.env.LCODE_CHECK_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: resolve(process.env.LCODE_CHECK_SCREENSHOTS, width + "-settings.png"),
          animations: "disabled",
        });
      }
      await page.keyboard.press("Escape");
      await page.getByRole("listbox").waitFor({ state: "hidden" });
      for (const [mode, label] of [...modes.slice(1), modes[0]]) {
        await trigger.click();
        await page.getByRole("option", { name: label, exact: true }).click();
        await page.waitForFunction(
          (mode) => document.querySelector('[data-testid="stored-mode"]').textContent === mode,
          mode,
        );
        await page.reload({ timeout: 30000 });
        await trigger.waitFor();
        assert.match(await trigger.innerText(), new RegExp(label));
        await page
          .getByRole("button", { name: /^sample /i })
          .first()
          .click();
        const details = page.getByRole("dialog");
        await details.getByText(label, { exact: true }).waitFor();
        assert.equal(
          await details.getByTestId("extension-security-switch-manual").count(),
          mode === "auto" || mode === "on-demand" ? 1 : 0,
        );
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden" });
        const picker = page.getByTestId("manual-picker");
        if (mode !== "disabled")
          await picker.getByRole("button", { name: "sample", exact: true }).waitFor();
        assert.equal(
          await picker.getByRole("button", { name: "sample", exact: true }).count(),
          mode === "disabled" ? 0 : 1,
        );
        if (mode !== "disabled") {
          await picker.getByRole("button", { name: "sample", exact: true }).waitFor();
          await picker.getByRole("button", { name: "sample", exact: true }).click();
          assert.match(await page.getByTestId("explicit-reference").innerText(), /sample/);
        }
        assert.equal(
          (await page.getByTestId("default-prompt").innerText()).includes("sample"),
          mode === "auto",
        );
        if (mode === "manual") {
          const screenshotRoot = resolve(".artifacts/skill-usage-modes");
          await mkdir(screenshotRoot, { recursive: true });
          await page.screenshot({ path: resolve(screenshotRoot, `${width}.png`), fullPage: true });
        }
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
      }
      await page.evaluate(() => sessionStorage.setItem("fail-mode-write", "true"));
      await trigger.click();
      await page
        .getByRole("option", { name: english ? "On demand" : "按需使用", exact: true })
        .click();
      await page.getByText("Fixture write failed", { exact: true }).waitFor();
      assert.equal(await page.getByTestId("stored-mode").innerText(), "auto");
      assert.equal(await trigger.isEnabled(), true);
      await page.evaluate(() => sessionStorage.removeItem("fail-mode-write"));

      // 模式恢复后，同一页已打开的引用菜单和提示词应同步更新。
      const sampleMention = page
        .getByTestId("manual-picker")
        .getByRole("button", { name: "sample", exact: true });
      await trigger.click();
      await page.getByRole("option", { name: english ? "Disabled" : "停用", exact: true }).click();
      await sampleMention.waitFor({ state: "hidden" });
      await page.getByTestId("skill-reset-modes").click();
      await sampleMention.waitFor();
      await trigger.getByText(english ? "Automatic" : "自动使用", { exact: true }).waitFor();
      assert.match(await page.getByTestId("default-prompt").innerText(), /sample/);

      // 验证磁盘新建技能热更新：无需刷新页面或重开客户端，设置页与已打开的引用面板同步出现新技能并自动升级目录监听
      assert.deepEqual(
        await page.evaluate(() =>
          window.__skillHotReloadFixture
            .getWatchedPaths()
            .map((item) => [item.path, item.recursive]),
        ),
        [["/fixture/repo", false]],
      );
      await page.evaluate(() => window.__skillHotReloadFixture.createSkillOnDiskAndEmitWatch());
      await page
        .getByRole("combobox", {
          name: english ? "Usage mode: hot-created" : "使用模式：hot-created",
        })
        .waitFor();
      await page
        .getByTestId("manual-picker")
        .getByRole("button", { name: "hot-created", exact: true })
        .waitFor();
      await page.waitForFunction(() =>
        window.__skillHotReloadFixture
          .getWatchedPaths()
          .some((item) => item.path === "/fixture/repo/.lcode/skills" && item.recursive === true),
      );

      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
