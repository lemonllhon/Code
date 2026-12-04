import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
import {
  runAutomationComposerCases,
  runShareConfirmationCases,
  runSyncCheckboxCases,
  runWhiteboardSliderCases,
} from "./component-migration-cases.mjs";
import { runNewControlsCases } from "./component-migration-controls-cases.mjs";

// 控件迁移首版（specs/frontend-ui-component-migration.md）的定向浏览器验收：
// C03 远端同步复选框、C04 分享确认、C05 白板 Slider 适配器、C06 自动化 Instructions 输入。
// 断言的是迁移完成后的目标契约；组件迁移落地前这些子测试失败是预期。
test(
  "component migration: sync checkboxes, share confirmation, slider adapter and composer textarea",
  { timeout: 240_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const origin = `http://127.0.0.1:${port}`;
    const artifacts = fileURLToPath(new URL("../../../.lcode/component-quality/", import.meta.url));
    await mkdir(artifacts, { recursive: true });
    const load = async (fixture, search = "") => {
      // 60s：dev server 对 fixture 的首次按需转换（含共享包源码链）在本机可能超过
      // setDefaultTimeout(10_000) 的默认值；只放宽导航等待，不放宽任何行为断言。
      await page.goto(`${origin}/test/fixtures/${fixture}${search}`, { timeout: 60_000 });
      await page.getByTestId("fixture-ready").waitFor();
    };

    await runSyncCheckboxCases({ t, page, load });
    await runShareConfirmationCases({ t, page, load, visibleBounds });
    await t.test(
      "chat attachments, preview actions and disclosure controls support touch and keyboard",
      async () => {
        const touch = await browser.newPage({
          viewport: { width: 320, height: 600 },
          hasTouch: true,
        });
        try {
          await touch.goto(`${origin}/test/fixtures/component-migration-share.html?chat-controls`, {
            timeout: 60_000,
          });
          const attachment = touch.getByRole("button", { name: "1 条评论", exact: true });
          const remove = touch.getByRole("button", { name: "移除代码评论", exact: true });
          const preview = touch.getByRole("dialog", { name: "1 条评论", exact: true });
          await attachment.tap();
          await preview.getByText("评论正文").waitFor();
          await touch.keyboard.press("Escape");
          await preview.waitFor({ state: "hidden" });
          await attachment.press("Space");
          await preview.getByText("评论正文").waitFor();
          const removeComment = preview.getByRole("button", { name: "移除代码评论", exact: true });
          assert.equal(await removeComment.evaluate((node) => getComputedStyle(node).opacity), "1");
          await removeComment.tap();
          assert.equal(await touch.getByTestId("removed-comments").innerText(), "1");
          await touch.keyboard.press("Escape");
          await preview.waitFor({ state: "hidden" });
          await remove.tap();
          assert.equal(await touch.getByTestId("removed-comments").innerText(), "2");
          assert.equal(await preview.count(), 0);

          const file = touch.getByRole("button", { name: "查看文件", exact: true });
          const tool = touch.locator("[data-testid^=tool-summary-trigger]").first();
          const arrow = tool.locator("svg");
          await arrow.waitFor();
          assert.equal(await arrow.evaluate((node) => getComputedStyle(node).opacity), "1");
          assert.equal(await tool.getAttribute("aria-expanded"), "false");
          await file.tap();
          await file.press("Enter");
          assert.equal(await touch.getByTestId("opened-files").innerText(), "2");
          assert.equal(await tool.getAttribute("aria-expanded"), "false");

          const summary = touch.getByText("查阅", { exact: true });
          const bounds = await summary.boundingBox();
          assert.ok(bounds);
          const textCenterY = bounds.y + bounds.height / 2;
          await touch.mouse.move(bounds.x + 1, textCenterY);
          await touch.mouse.down();
          await touch.mouse.move(bounds.x + bounds.width - 1, textCenterY, { steps: 7 });
          await touch.mouse.up();
          assert.equal(await touch.evaluate(() => document.getSelection()?.toString()), "查阅");
          assert.equal(await tool.getAttribute("aria-expanded"), "false");
          await touch.context().grantPermissions(["clipboard-read", "clipboard-write"]);
          await touch.keyboard.press("ControlOrMeta+c");
          await touch.waitForFunction(
            async () => (await navigator.clipboard.readText()) === "查阅",
          );
          await touch.evaluate(() => document.getSelection()?.removeAllRanges());

          await summary.tap();
          assert.equal(await tool.getAttribute("aria-expanded"), "true");
          await tool.press("Enter");
          assert.equal(await tool.getAttribute("aria-expanded"), "false");
          await tool.press("Enter");
          assert.equal(await tool.getAttribute("aria-expanded"), "true");
          await touch.getByText("工具输出正文").waitFor();
          assert.equal(await tool.locator("..").getAttribute("title"), null);

          const command = touch.getByTestId("tool-summary-trigger-chat-command");
          await command.press("Enter");
          const commandBlock = touch.getByTestId("tool-command-code");
          await commandBlock.waitFor();
          await commandBlock.getByRole("button", { name: "自动换行" }).press("Enter");
          assert.equal(
            await commandBlock
              .getByRole("button", { name: "自动换行" })
              .getAttribute("aria-pressed"),
            "false",
          );
          await commandBlock.getByRole("button", { name: "复制命令" }).press("Enter");
          await touch.waitForFunction(
            async () =>
              (await navigator.clipboard.readText()) ===
              "echo first\necho second\necho third\necho last",
          );
          const fallback = touch.getByTestId("tool-summary-trigger-chat-fallback");
          await fallback.press("Enter");
          await touch.getByText("自定义工具失败", { exact: true }).first().waitFor();
          const rawTrigger = touch.getByRole("button", { name: "查看原始数据", exact: true });
          const raw = touch.getByTestId("tool-fallback-json");
          await rawTrigger.waitFor();
          assert.equal(await raw.count(), 0);
          await rawTrigger.press("Enter");
          await raw.getByRole("button", { name: "复制代码" }).press("Enter");
          await touch.waitForFunction(async () => {
            const text = await navigator.clipboard.readText();
            return (
              text.startsWith("{") && JSON.parse(text).input.fixture === "raw details are preserved"
            );
          });

          const diagnostics = touch.getByTestId("conversation-share-success-warning");
          const warning = diagnostics.getByRole("button");
          await warning.press("Enter");
          assert.equal(await warning.getAttribute("aria-expanded"), "true");
          await diagnostics.getByRole("listitem").waitFor();

          for (const fromPreview of [true, false]) {
            await touch.goto(
              `${origin}/test/fixtures/component-migration-share.html?chat-controls&remove-last`,
            );
            await attachment.waitFor();
            if (fromPreview) {
              await attachment.press("Enter");
              await removeComment.press("Enter");
            } else {
              await remove.press("Enter");
            }
            await attachment.waitFor({ state: "detached" });
            await preview.waitFor({ state: "detached" });
            const editor = touch.getByRole("textbox", { name: "编辑消息" });
            assert.ok(await editor.evaluate((element) => document.activeElement === element));
          }
        } finally {
          await touch.close();
        }
      },
    );
    await runWhiteboardSliderCases({ t, page, load });
    await runAutomationComposerCases({ t, page, load });
    await runNewControlsCases({ t, page, load });
    assert.deepEqual(errors, []);

    async function visibleBounds(locator, width, height) {
      const box = await locator.boundingBox();
      assert.ok(
        box &&
          box.x >= -1 &&
          box.y >= -1 &&
          box.x + box.width <= width + 1 &&
          box.y + box.height <= height + 1,
        JSON.stringify(box),
      );
    }
  },
);
