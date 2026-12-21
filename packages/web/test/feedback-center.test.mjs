import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "FeedbackCenter defaults diagnostic logs to enabled, opens GitHub Issues safely, and supports ticket jump & local-only deletion",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);

    for (const [width, locale, expectedLogsHint, ticketsBtnName, refreshBtnName] of [
      [1280, "zh-CN", "默认开启", "我的反馈", "刷新"],
      [390, "en-US", "On by default", "My feedback", "Refresh"],
    ]) {
      await t.test(`viewport=${width} locale=${locale}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        page.setDefaultTimeout(10_000);
        page.setDefaultNavigationTimeout(45_000);
        const pageErrors = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));

        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/feedback-center.html?locale=${locale}`,
        );

        const logsSwitch = page.getByTestId("feedback-logs-opt-in");
        await logsSwitch.waitFor();
        assert.equal(await logsSwitch.getAttribute("aria-checked"), "true");
        await page.getByText(expectedLogsHint, { exact: false }).waitFor();

        const fakeToken = ["ghp", "abcdefghijklmnopqrstuvwxyz123456"].join("_");
        await page.locator("textarea").fill(`SSH pairing hang ${fakeToken}`);
        await page.getByTestId("feedback-open-github").click();

        const openedSubmitUrl = await page.evaluate(() =>
          globalThis.__feedbackFixture.openedUrls.at(-1),
        );
        assert.ok(openedSubmitUrl);
        assert.equal(
          openedSubmitUrl.startsWith("https://github.com/lemon-casino/LemonCode/issues/new?"),
          true,
        );
        assert.equal(openedSubmitUrl.includes(fakeToken), false);

        // 切换到「我的反馈」视图，验证外部跳转、删除失败保留原行与成功本地删除。
        await page.getByRole("button", { name: ticketsBtnName, exact: true }).click();
        await page.getByText("#128", { exact: true }).waitFor();
        await page.getByText("#129", { exact: true }).waitFor();

        const openExternalButtons = page.getByTestId("feedback-ticket-open-external");
        await openExternalButtons.first().click();
        assert.equal(
          await page.evaluate(() => globalThis.__feedbackFixture.openedUrls.at(-1)),
          "https://github.com/lemon-casino/LemonCode/issues/128",
        );

        // 第二条未提供显式 external_url，按 #129 推导 GitHub Issue 链接。
        await openExternalButtons.nth(1).click();
        assert.equal(
          await page.evaluate(() => globalThis.__feedbackFixture.openedUrls.at(-1)),
          "https://github.com/lemon-casino/LemonCode/issues/129",
        );

        // 删除失败：保留目标行可见并展示错误提示。
        await page.evaluate(() => {
          globalThis.__feedbackFixture.failNextDelete = true;
        });
        const deleteButtons = page.getByTestId("feedback-ticket-delete-local");
        await deleteButtons.first().click();
        await page.getByText("disk locked", { exact: false }).waitFor();
        assert.equal(await page.getByText("#128", { exact: true }).count(), 1);

        // 删除成功：立即从列表移除 #128，保留 #129。
        await page.evaluate(() => {
          globalThis.__feedbackFixture.failNextDelete = false;
        });
        await deleteButtons.first().click();
        await page.waitForFunction(
          () => ![...document.querySelectorAll("span")].some((el) => el.textContent === "#128"),
        );
        assert.equal(await page.getByText("#129", { exact: true }).count(), 1);

        // 点击刷新按钮应携带 refreshStatuses: true。
        await page.getByRole("button", { name: refreshBtnName, exact: true }).click();
        const lastQuery = await page.evaluate(() =>
          globalThis.__feedbackFixture.listQueries.at(-1),
        );
        assert.equal(lastQuery?.refreshStatuses, true);
        assert.deepEqual(pageErrors, []);
        await page.close();
      });
    }

    const upload = ["create", "prepare", "upload", "cleanup", "dispose"];
    for (const [logs, detail, expectedSteps] of [
      ["empty", "未附日志，今天没有可用的诊断日志。", ["create", "prepare", "cleanup", "dispose"]],
      ["partial", "Uploaded logs (3 total, 2 truncated).", upload],
      ["full", "已上传 3 份日志，均未截断。", upload],
      ["count", "已上传 1 份日志。", upload],
      [
        "retry",
        "已上传 3 份日志，其中 2 份仅保留末尾记录。",
        ["create", "prepare", "upload", "upload", "cleanup", "dispose"],
      ],
      ["legacy", undefined, upload],
      ["disabled", undefined, ["create"]],
      ["failure", undefined, upload],
    ]) {
      await t.test(`feedback log submission: ${logs}`, async (scenario) => {
        const mobile = logs === "partial";
        const page = await browser.newPage({
          viewport: { width: mobile ? 320 : 1280, height: 844 },
        });
        scenario.after(() => page.close());
        page.setDefaultTimeout(10_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const locale = mobile ? "en-US" : "zh-CN";
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/feedback-center.html?locale=${locale}&logs=${logs}`,
        );
        await page.locator("textarea").fill("Fixture issue");
        if (logs === "disabled") await page.getByTestId("feedback-logs-opt-in").click();
        await page
          .getByRole("button", { name: mobile ? "Submit feedback" : "提交反馈", exact: true })
          .click();
        const toast = page.locator('#lcode-toast-host [role="status"]');
        if (logs === "retry") {
          const resume = page.getByRole("button", { name: "继续上传", exact: true });
          await resume.waitFor();
          assert.equal(await toast.count(), 0);
          await resume.click();
        }
        if (logs === "failure") {
          await page.getByText("反馈提交失败", { exact: true }).waitFor();
          assert.equal(await toast.count(), 0);
        } else {
          await toast.waitFor();
          const expected = detail
            ? `${mobile ? "Ticket created. " : "工单已创建。"}${detail}`
            : "反馈已提交，我们会尽快处理。";
          assert.equal(await toast.textContent(), expected);
          if (detail) {
            const summary = page.locator("button").getByText(detail, { exact: true });
            await summary.waitFor();
            assert.ok(await summary.evaluate((node) => node.scrollWidth <= node.clientWidth));
            assert.equal(
              await page
                .getByText(mobile ? "Submitting feedback" : "正在提交反馈", { exact: true })
                .count(),
              0,
            );
          }
        }
        assert.deepEqual(
          await page.evaluate(() => globalThis.__feedbackFixture.submissionSteps),
          expectedSteps,
        );
        assert.deepEqual(errors, []);
      });
    }
  },
);
