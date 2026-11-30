import assert from "node:assert/strict";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function settledBackground(locator) {
  return locator.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
    return getComputedStyle(element).backgroundColor;
  });
}

test(
  "the moment menu stays compact and scrolls independently of the conversation",
  { timeout: 180000 },
  async (t) => {
    const { ProductProjection } = await tsImport(
      new URL(
        "../../../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection.ts",
        import.meta.url,
      ).href,
      import.meta.url,
    );
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const longTitle =
      "Check the release baseline and compare generated assets with the committed inventory";

    for (const [width, height, count, english] of [
      [1280, 900, 4],
      [1280, 900, 18],
      [1280, 900, 49, true],
      [320, 360, 18],
      [320, 360, 18, true],
    ]) {
      const sessionId = "owner-recovery-session";
      const projection = new ProductProjection(sessionId, "observed");
      let seq = 0;
      function apply(type, payload) {
        projection.applyEvent({
          id: String(++seq),
          sessionId,
          turnId: "moment-menu-turn",
          traceId: "trace",
          sequenceNumber: seq,
          timestamp: new Date(100_000 + seq * 1000),
          type,
          payload,
        });
      }
      apply("turn_started", { turnNumber: 1, input: "Verify release inputs", messageId: "user" });
      for (let number = 1; number <= count; number++) {
        const toolCallId = String(number);
        apply("tool_call_scheduled", {
          toolCallId,
          toolName: "Bash",
          input: {
            description: number === 1 ? longTitle : `Verify input ${number}`,
            command: "verify-input",
          },
        });
        apply("tool_call_result", {
          toolCallId,
          duration: 1,
          result: { success: true, content: `Input ${number} checked` },
        });
      }
      apply("turn_complete", {
        response: "Review complete.",
        tokenCount: 0,
        toolCallCount: count,
        duration: 60_000,
        resultType: "success",
      });

      const page = await browser.newPage({ viewport: { width, height } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((snapshot) => {
        window.__initialProjectedSnapshot = snapshot;
      }, projection.getSnapshot());
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?owner-recovery${english ? "&english" : ""}`,
        {
          waitUntil: "commit",
        },
      );
      const picker = page.getByTestId("conversation-moment-picker");
      await picker.waitFor({ timeout: 60_000 }).catch(async (error) => {
        throw new Error(
          `Moment menu unavailable (${width}x${height}): ${errors.join("\n")}\n${await page.locator("body").innerText()}\n${diagnostics()}`,
          { cause: error },
        );
      });
      assert.equal(await picker.getAttribute("title"), null);
      await page.locator("html").evaluate((root, compact) => {
        root.className = compact ? "dark theme-zai-dark" : "theme-zai-light";
      }, width === 320);
      assert.equal(await picker.getAttribute("aria-expanded"), "false");
      assert.equal(await picker.locator("svg").count(), 1);
      assert.equal(await picker.locator('svg.lucide-clock-3[aria-hidden="true"]').count(), 1);
      assert.ok(
        await picker.evaluate((element) => {
          const radius = Number.parseFloat(getComputedStyle(element).borderTopLeftRadius);
          return radius >= element.offsetHeight / 2;
        }),
      );
      const restingBackground = await settledBackground(picker);

      await picker.click();
      const menu = page.getByRole("menu", { name: english ? "Moments" : "时刻" });
      await menu.waitFor();
      await page.mouse.move(0, 0);
      assert.equal(await picker.getAttribute("aria-expanded"), "true");
      assert.notEqual(await settledBackground(picker), restingBackground);
      const choices = menu.getByRole("menuitemradio");
      if (count === 49) {
        const earlier = menu.getByRole("menuitem", { name: "Show earlier moments" });
        assert.equal(await choices.count(), 48);
        await earlier.press("Enter");
        await choices.getByText(longTitle, { exact: true }).click();
        await menu.waitFor({ state: "detached" });
        await picker.click();
        const selected = menu.getByRole("menuitemradio", { checked: true });
        await selected.getByText(longTitle, { exact: true }).waitFor();
        assert.equal(await choices.count(), 49);
        await earlier.press("Enter");
        assert.equal(await choices.getByText(longTitle, { exact: true }).count(), 1);
        await page.close();
        continue;
      }
      assert.equal(await choices.count(), count);
      const geometry = await menu.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          height: element.offsetHeight,
          width: element.offsetWidth,
          overflow: element.scrollHeight - element.clientHeight,
          horizontalOverflow: element.scrollWidth - element.clientWidth,
          availableHeight: Number.parseFloat(
            style.getPropertyValue("--radix-dropdown-menu-content-available-height"),
          ),
        };
      });
      assert.ok(
        Math.abs(geometry.height - Math.min(256, geometry.availableHeight)) <= 1,
        JSON.stringify(geometry),
      );
      assert.equal(geometry.width, Math.min(352, width - 16));
      assert.equal(geometry.horizontalOverflow, 0);
      const longChoice = choices.first().getByText(longTitle, { exact: true });
      const shortChoice = choices.nth(1).getByText("Verify input 2", { exact: true });
      const [longBox, shortBox] = await Promise.all([
        longChoice.boundingBox(),
        shortChoice.boundingBox(),
      ]);
      assert.ok(longBox && shortBox && longBox.height > shortBox.height);
      assert.equal(longBox.x, shortBox.x);

      if (count === 18) {
        assert.ok(geometry.overflow > 0);
        const timeline = page.getByTestId("v4-timeline");
        const menuElement = await menu.elementHandle();
        assert.ok(menuElement);
        const backgroundTop = await timeline.evaluate((element) => {
          element.style.paddingBottom = "100vh";
          return element.scrollTop;
        });
        await menu.hover();
        await page.mouse.wheel(0, 600);
        await page.waitForFunction((element) => element.scrollTop > 0, menuElement);
        assert.equal(await timeline.evaluate((element) => element.scrollTop), backgroundTop);

        await page.keyboard.press("End");
        const lastChoice = choices.last();
        await lastChoice.waitFor();
        assert.equal(
          await lastChoice.evaluate((element) => element === document.activeElement),
          true,
        );
      } else {
        assert.equal(geometry.overflow, 0);
      }
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("data-testid") === "conversation-moment-picker",
      );

      if (count === 4 || width < 352) {
        await picker.click();
        await longChoice.click();
        await menu.waitFor({ state: "detached" });
        await page.mouse.move(0, 0);
        const latest = page.getByTestId("conversation-moment-latest");
        await latest.waitFor();
        assert.equal(await picker.getAttribute("aria-expanded"), "false");
        assert.ok((await picker.getAttribute("aria-label"))?.includes(longTitle));
        assert.notEqual(await settledBackground(picker), restingBackground);
        const [pickerBox, latestBox] = await Promise.all([
          picker.boundingBox(),
          latest.boundingBox(),
        ]);
        assert.ok(pickerBox && latestBox);
        assert.ok(pickerBox.x + pickerBox.width <= latestBox.x);
        assert.ok(latestBox.x + latestBox.width <= width);
        if (english) {
          await page
            .locator("html")
            .evaluate((root) => root.style.setProperty("--ui-font-size", "20px"));
        }
        const latestLabel = latest.getByText(english ? "Back to latest" : "回到最新", {
          exact: true,
        });
        assert.ok(
          await latestLabel.evaluate((element) => element.scrollWidth <= element.clientWidth),
          "the return label must remain legible beside a long selected moment",
        );
        if (english) {
          await page
            .locator("html")
            .evaluate((root) => root.style.removeProperty("--ui-font-size"));
        }

        await picker.click();
        await menu.waitFor();
        await page.mouse.move(0, 0);
        const chosen = menu.getByRole("menuitemradio", { checked: true });
        assert.equal(await chosen.count(), 1);
        assert.ok((await chosen.innerText()).includes(longTitle));
        assert.ok(
          await chosen.locator('[data-slot="dropdown-menu-radio-item-indicator"] svg').isVisible(),
        );
        assert.notEqual(await settledBackground(chosen), await settledBackground(choices.nth(1)));
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
        await latest.press("Enter");
        await latest.waitFor({ state: "detached" });
        assert.ok(await picker.evaluate((element) => document.activeElement === element));
        await page.mouse.move(0, 0);
        assert.equal(await settledBackground(picker), restingBackground);
      }
      await page.close();
    }
  },
);
