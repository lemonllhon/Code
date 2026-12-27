import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("workflow questions open automatically and settle once", { timeout: 120_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    const mobile = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    const errors = [];
    t.diagnostic(`Verify question delivery on ${width}px, ${mobile ? "mobile" : "desktop"}`);
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/workflow-execution-progress.html`);
      const scenario = page.getByLabel("Scenario", { exact: true });
      const dock = page.getByTestId("workflow-question-dock");
      const text = dock.getByTestId("workflow-question-text");
      const answer = dock.getByTestId("workflow-question-answer");
      const submit = dock.getByTestId("workflow-question-submit");
      const options = dock.getByTestId("workflow-question-option");
      const toggle = dock.getByTestId("workflow-question-toggle");
      const status = page.getByTestId("fixture-answer");
      const activate = (locator) => (mobile ? locator.tap() : locator.click());
      const control = (name) => activate(page.getByRole("button", { name, exact: true }));
      const assertCommand = async (attempts, qid, answer) => {
        await page.getByRole("button", { name: "Accept answer", exact: true }).waitFor();
        assert.equal(await status.getAttribute("data-attempts"), String(attempts));
        // innerText 会合并连续空格，必须核对提交的原文。
        assert.deepEqual(JSON.parse(await status.textContent()), {
          runId: "fixture-progress",
          qid,
          answer,
        });
        assert.equal(await submit.isDisabled(), true);
      };
      await page
        .getByTestId("fixture-projection-state")
        .filter({ hasText: "live · syncing=false" })
        .waitFor();
      assert.equal(await dock.isVisible(), false);
      if (mobile) {
        await control("Light");
        await control("zh-CN");
        await page.getByLabel("Profile", { exact: true }).selectOption("web-remote-replayable");
      }
      await scenario.selectOption("question");
      await page.getByTestId("workflow-run-question").waitFor();
      await answer.waitFor();
      assert.match(await dock.innerText(), /Reader/);
      assert.match(await text.innerText(), /Which file should be reviewed/);
      assert.equal(await answer.evaluate((field) => field === document.activeElement), false);
      if (mobile) {
        assert.ok(
          await answer.evaluate((field) => parseFloat(getComputedStyle(field).fontSize) >= 16),
        );
      }
      assert.equal(await options.count(), 0);
      await answer.fill("   ");
      assert.equal(await submit.isDisabled(), true);
      const draft = "  Review the specification.\n";
      await answer.fill(draft);
      await activate(toggle);
      await answer.waitFor({ state: "hidden" });
      await control("Refresh questions");
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.equal(await answer.isVisible(), false);
      await activate(toggle);
      assert.equal(await answer.inputValue(), draft);

      await control("Read only");
      assert.ok(!(await submit.isVisible()) || (await submit.isDisabled()));
      await control("Enable answers");
      await control("Begin sync");
      await page
        .getByTestId("fixture-projection-state")
        .filter({ hasText: "syncing=true" })
        .waitFor();
      assert.ok(!(await submit.isVisible()) || (await submit.isDisabled()));
      await control("Finish sync");
      await page
        .getByTestId("fixture-projection-state")
        .filter({ hasText: "syncing=false" })
        .waitFor();
      assert.equal(await answer.inputValue(), draft);
      await activate(toggle);
      await answer.waitFor({ state: "hidden" });
      await control("Add question");
      await answer.waitFor();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      await activate(dock.getByTestId("workflow-question-next"));
      assert.match(await text.innerText(), /Which scope/);
      assert.match(await dock.innerText(), /Choose one scope/);
      assert.equal(await answer.inputValue(), "");
      assert.deepEqual(await options.allInnerTexts(), [
        "Only tests",
        "Include implementation",
        "a".repeat(200),
      ]);
      assert.ok(
        await options
          .last()
          .evaluate(
            (option) =>
              option.scrollWidth <= option.clientWidth &&
              option.scrollHeight <= option.clientHeight,
          ),
        "a long option wraps inside the button",
      );
      await activate(options.first());
      assert.equal(await answer.inputValue(), "Only tests");
      assert.equal(await status.getAttribute("data-attempts"), "0", "choosing does not submit");
      await answer.fill("Only tests in src");
      assert.ok(await dock.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await activate(dock.getByTestId("workflow-question-prev"));
      assert.equal(await answer.inputValue(), draft);

      if (mobile) await activate(submit);
      else await submit.press("Enter");
      await assertCommand(1, "fixture-question", draft);
      await control("Fail answer");
      await dock.getByTestId("workflow-question-error").waitFor();
      assert.equal(await answer.inputValue(), draft);
      await activate(submit);
      await assertCommand(2, "fixture-question", draft);
      if (mobile) {
        // 主代理先答，下一题出现后再交付上一题的拒绝，不能清空或锁住下一题。
        await control("Agent answered");
        await text.filter({ hasText: "Which scope?" }).waitFor();
        await control("Reject late answer");
      } else {
        await control("Accept answer");
      }
      await text.filter({ hasText: "Which scope?" }).waitFor();
      assert.equal(await answer.inputValue(), "Only tests in src");
      assert.equal(await dock.getByTestId("workflow-question-error").isVisible(), false);
      await activate(submit);
      await assertCommand(3, "fixture-choice", "Only tests in src");
      await control("Accept answer");
      await dock.waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("workflow-run-question").count(), 0);
      assert.equal(await page.getByTestId("workflow-digest-questions").count(), 0);
      assert.equal(await status.getAttribute("data-attempts"), "3");
      // 已答回执早于投影到达时，应保留提示并锁定输入，等待原运行撤题。
      await control("Add question");
      await answer.waitFor();
      assert.equal(await answer.inputValue(), "");
      await activate(options.nth(1));
      await activate(submit);
      await assertCommand(4, "fixture-choice", "Include implementation");
      await control("Reject late answer");
      await dock
        .getByRole("status")
        .filter({ hasText: /already has an answer|问题已有答复/ })
        .waitFor();
      await control("Refresh questions");
      assert.equal(await answer.isDisabled(), true);
      assert.equal(await submit.isDisabled(), true);
      await scenario.selectOption("model");
      await dock.waitFor({ state: "hidden" });
      assert.equal(await status.count(), 0);
      await scenario.selectOption("question");
      await answer.fill(draft);
      await activate(submit);
      await control("Legacy runtime");
      await dock.getByTestId("workflow-question-error").waitFor();
      assert.match(await dock.innerText(), /运行端|runtime/i);
      assert.equal(await submit.isDisabled(), true);
      assert.equal(await answer.inputValue(), draft);
      assert.deepEqual(errors, []);
    } catch (error) {
      t.diagnostic(`Question delivery failure on ${width}px: ${errors.join(", ")}`);
      throw error;
    } finally {
      await page.context().close();
    }
  }
});
