import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "team-chat keeps member tools visible between calls and while streaming",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    async function openRoom(testCase, width, locale = "zh-CN") {
      const page = await browser.newPage({
        viewport: { width, height: 860 },
        reducedMotion: "reduce",
      });
      testCase.after(() => page.close());
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(15000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/team-chat.html?locale=${locale}`);
      const el = (id) => page.getByTestId(id);
      await el("team-chat-quick-input").fill("给 zcode-full 组建后端、前端和审查小队");
      await el("team-chat-quick-submit").click();
      await el("team-chat-quick-confirm-btn").click();
      await el("team-room-input").fill("模拟成员工具进度");
      await el("team-room-send-btn").click();
      await el("team-live-turn-backend").waitFor();
      return { page, el, errors };
    }

    for (const [event, expected, liveCount] of [
      ["stream-tools", "正在核对接口定义。", 3],
      ["finish-tools", "接口核对完成。", 0],
    ]) {
      await t.test(`an earlier progress response cannot overwrite ${event}`, async (testCase) => {
        const { page, el, errors } = await openRoom(testCase, 1280);
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              window.addEventListener("team-fixture:progress-held", () => resolve(true), {
                once: true,
              });
              window.dispatchEvent(new Event("team-fixture:hold-progress"));
            }),
        );
        await page.evaluate(
          (next) => window.dispatchEvent(new Event(`team-fixture:${next}`)),
          event,
        );
        const timeline = el("team-room-timeline");
        await timeline.getByText(expected).waitFor();
        await page.evaluate(async () => {
          window.dispatchEvent(new Event("team-fixture:release-old-data"));
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
        });
        assert.equal(await timeline.locator('[data-testid^="team-live-turn-"]').count(), liveCount);
        assert.equal(await timeline.getByText(expected).count(), 1);
        assert.deepEqual(errors, []);
      });
    }

    await t.test("narrow English layout keeps long names and status visible", async (testCase) => {
      const { el, errors } = await openRoom(testCase, 320, "en-US");
      const backend = el("team-live-turn-backend");
      const toggle = backend.getByTestId("team-live-tools-toggle");
      assert.match(await toggle.innerText(), /26 tool calls/);
      await toggle.click();
      assert.match(await backend.innerText(), /Last 12 tool calls/);
      assert.match(await backend.innerText(), /Failed/);
      assert.match(await backend.innerText(), /Completed/);
      assert.ok(await backend.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.deepEqual(errors, []);
    });

    for (const width of [390, 1280]) {
      await t.test(`member progress at ${width}px`, async (testCase) => {
        const { page, el, errors } = await openRoom(testCase, width);
        const backend = el("team-live-turn-backend");
        const frontend = el("team-live-turn-frontend");
        const reviewer = el("team-live-turn-reviewer");
        const preview = await backend.innerText();
        assert.match(preview, /已调用\s*26\s*次工具/);
        assert.match(preview, /核对登录接口/);
        assert.ok((preview.match(/正在思考/g) ?? []).length <= 1);
        assert.match(preview, /server\.ts/);
        assert.doesNotMatch(preview, /login\.tsx/);
        assert.match(await frontend.innerText(), /login\.tsx/);
        assert.match(await frontend.innerText(), /执行中/);
        assert.match(await reviewer.innerText(), /已调用\s*5\s*次工具/);
        assert.equal(await reviewer.getByTestId("team-live-tools-toggle").count(), 0);
        await el("team-room-back-btn").click();
        await page.getByRole("button", { name: "进入群聊" }).click();
        await backend.waitFor();
        assert.match(await backend.innerText(), /server\.ts/);

        const toggle = backend.getByTestId("team-live-tools-toggle");
        const list = backend.getByTestId("team-live-tools-list");
        assert.equal(await toggle.getAttribute("aria-expanded"), "false");
        await toggle.press("Enter");
        await list.waitFor();
        assert.equal(await toggle.getAttribute("aria-expanded"), "true");
        assert.equal(await list.getByRole("listitem").count(), 12);
        const details = await list.innerText();
        assert.match(details, /routes/);
        assert.match(details, /失败/);
        assert.match(details, /server\.ts/);
        assert.match(details, /已完成/);
        assert.match(details, /validateAuthenticationRequestParameters\.test\.ts/);
        assert.equal(await frontend.getByTestId("team-live-tools-list").isVisible(), false);
        assert.ok(await backend.evaluate((node) => node.scrollWidth <= node.clientWidth));

        await page.evaluate(() => window.dispatchEvent(new Event("team-fixture:stream-tools")));
        await backend.getByText("正在核对接口定义。").waitFor();
        assert.equal(await list.isVisible(), true);
        await toggle.press("Space");
        await list.waitFor({ state: "hidden" });
        assert.match(await backend.innerText(), /server\.ts/);

        await page.evaluate(() => window.dispatchEvent(new Event("team-fixture:finish-tools")));
        const timeline = el("team-room-timeline");
        await timeline.getByText("接口核对完成。").waitFor();
        assert.equal(await timeline.locator('[data-testid^="team-live-turn-"]').count(), 0);
        const summary = timeline.getByRole("button", { name: /已调用\s*26\s*次工具/ });
        assert.equal(await summary.count(), 1);
        await summary.click();
        await timeline.getByText("已保留 12 条操作记录").waitFor();
        await timeline.getByText(/Read server\.ts/).waitFor();
        assert.deepEqual(errors, []);
      });
    }
  },
);
