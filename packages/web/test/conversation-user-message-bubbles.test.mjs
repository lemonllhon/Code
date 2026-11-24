import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { THEME_OPTIONS } from "@lcode/ui/theme-config";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const bubbleSelector = '[data-v4-user-input-bubble="true"]';
const shortText = "请检查导出结果";
const longText =
  "请核对两份导出文件的字段顺序和编码，并保留原始文件供后续比对。\n\n" +
  `完整路径：/exports/${"very-long-path-segment".repeat(24)}/report.txt`;

function readBubbleStyle(bubble) {
  const style = getComputedStyle(bubble);
  const { right, width } = bubble.getBoundingClientRect();
  const row = bubble.parentElement.getBoundingClientRect();
  const body = bubble.querySelector("[data-v4-user-input-collapsible-content]");
  return {
    width,
    rowWidth: row.width,
    rightInset: row.right - right,
    radii: [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ],
    border: style.borderTopWidth,
    fill: style.backgroundColor,
    foreground: style.color,
    horizontalOverflow: body.scrollWidth - body.clientWidth,
  };
}

function luminance(rgb) {
  const [red, green, blue] = rgb.match(/\d+/g).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

test("用户气泡在桌面和手机中保持右对齐、可读并支持长文操作", { timeout: 120_000 }, async (t) => {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    await t.test(`${width}px`, async (caseTest) => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
        hasTouch: width === 390,
        permissions: ["clipboard-read", "clipboard-write"],
        reducedMotion: "reduce",
      });
      const errors = [];
      try {
        const page = await context.newPage();
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("requestfailed", (request) =>
          errors.push(`${request.failure()?.errorText} ${request.url()}`),
        );
        page.setDefaultTimeout(10_000);
        const fixture = `http://127.0.0.1:${port}/test/fixtures/conversation-send.html`;
        await page.goto(`${fixture}?existing`, {
          timeout: 60_000,
        });
        const editor = page.getByTestId("v4-composer-input");
        await editor.waitFor({ timeout: 60_000 });
        const bubbles = page.locator(bubbleSelector);
        for (const message of [shortText, longText]) {
          await editor.fill(message);
          await page.getByTestId("v4-composer-send").click();
          await bubbles
            .filter({ hasText: message === shortText ? shortText : "完整路径" })
            .waitFor();
        }

        const short = await bubbles.first().evaluate(readBubbleStyle);
        const longBubble = bubbles.last();
        const long = await longBubble.evaluate(readBubbleStyle);
        const body = longBubble.locator("[data-v4-user-input-collapsible-content]");
        assert.equal(await body.textContent(), longText, "保留正文及手动换行");
        assert.ok(short.width < long.width / 2, "短气泡随内容收宽");
        for (const bubble of [short, long]) {
          assert.ok(Math.abs(bubble.rightInset) <= 1, "气泡贴齐消息行右侧");
          assert.ok(bubble.width <= Math.min(bubble.rowWidth * 0.9, 576) + 1, "长文保留左侧留白");
          assert.deepEqual(bubble.radii, ["12px", "12px", "12px", "12px"]);
          assert.equal(bubble.border, "0px");
          assert.equal(bubble.horizontalOverflow, 0);
        }

        const fills = new Set();
        for (const { id, base } of THEME_OPTIONS.filter(({ base }) => base !== "dynamic")) {
          await page.emulateMedia({ colorScheme: base === "dark" ? "light" : "dark" });
          await page.locator("html").evaluate(
            (root, parts) => {
              root.className = [`theme-${parts.id}`, parts.base === "dark" ? "dark" : ""].join(" ");
            },
            { id, base },
          );
          const { fill, foreground } = await longBubble.evaluate(readBubbleStyle);
          const [low, high] = [luminance(fill), luminance(foreground)].sort((a, b) => a - b);
          assert.ok((high + 0.05) / (low + 0.05) >= 4.5, `${id} 正文对比度`);
          fills.add(fill);
        }
        assert.equal(fills.size, THEME_OPTIONS.length - 1, "旧消息随主题变更底色");

        if (width === 1280) {
          const pane = page.getByRole("main");
          const column = longBubble.locator("xpath=ancestor::*[@data-v4-timeline-content-column]");
          const settleColumnWidth = (element) =>
            Promise.all(element.getAnimations().map((animation) => animation.finished));
          await pane.evaluate((el) => (el.style.maxWidth = "320px"));
          await column.evaluate(settleColumnWidth);
          const narrow = await longBubble.evaluate(readBubbleStyle);
          assert.ok(narrow.rowWidth > 0 && narrow.rowWidth <= 320);
          assert.ok(narrow.width <= narrow.rowWidth * 0.9 + 1);
          assert.equal(narrow.horizontalOverflow, 0);
          await pane.evaluate((el) => el.style.removeProperty("max-width"));
          await column.evaluate(settleColumnWidth);
        }

        if (process.env.LCODE_TEST_ARTIFACT_DIR) {
          await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
          await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
          await page.locator("html").evaluate((root, mobile) => {
            root.className = mobile ? "dark theme-zai-dark" : "theme-zai-light";
          }, width === 390);
          await page.mouse.move(0, 0);
          const shortBounds = await bubbles.first().boundingBox();
          const longBounds = await longBubble.boundingBox();
          const left = width === 390 ? 0 : Math.floor(longBounds.x - 64);
          const top = Math.floor(shortBounds.y - 24);
          await page.screenshot({
            clip: {
              x: left,
              y: top,
              width: Math.min(width - left, Math.ceil(longBounds.x + longBounds.width + 32 - left)),
              height: Math.ceil(longBounds.y + longBounds.height + 36 - top),
            },
            path: join(process.env.LCODE_TEST_ARTIFACT_DIR, `user-message-bubbles-${width}.png`),
          });
        }

        const expand = longBubble.getByRole("button", { name: "展开" });
        await expand.click();
        assert.equal(
          await longBubble.getByRole("button", { name: "收起" }).getAttribute("aria-expanded"),
          "true",
        );
        assert.ok(await body.evaluate((el) => el.clientHeight >= el.scrollHeight - 1));
        await longBubble.getByRole("button", { name: "收起" }).click();
        assert.equal(await expand.getAttribute("aria-expanded"), "false");
        const copy = page.getByTestId("v4-copy-2");
        if (width === 390) {
          assert.equal(
            await copy.evaluate((el) => getComputedStyle(el.parentElement).opacity),
            "1",
          );
        } else {
          await longBubble.hover();
        }
        await copy.click();
        await page.waitForFunction(
          async (text) => (await navigator.clipboard.readText()) === text,
          longText,
        );

        await page.goto(`${fixture}?shareUserMessages&theme=zai-light`, { timeout: 60_000 });
        const sharedRows = page.locator('[data-conversation-share-row-kind="userInput"]');
        const sharedBubble = sharedRows.first().locator(bubbleSelector);
        assert.equal(await sharedBubble.textContent(), "分享的用户消息");
        const sharedStyle = await sharedBubble.evaluate(readBubbleStyle);
        assert.deepEqual(sharedStyle.radii, short.radii);
        assert.equal(sharedStyle.border, short.border);
        assert.equal(await sharedRows.last().locator(bubbleSelector).count(), 0);
        assert.equal(await sharedRows.last().getByText("report.txt").count(), 1);
      } catch (error) {
        caseTest.diagnostic([...errors, diagnostics()].join("\n"));
        throw error;
      } finally {
        await context.close();
      }
    });
  }
});
