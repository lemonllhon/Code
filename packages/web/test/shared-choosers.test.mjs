import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "shared choosers handle disable, labels and input modality",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const url = `http://127.0.0.1:${port}/test/fixtures/shared-choosers.html`;
    const load = async (options) => {
      const page = await browser.newPage(options);
      page.setDefaultTimeout(8_000);
      await page.goto(url, { timeout: 60_000 });
      return page;
    };
    const disable = (page, disabled) =>
      page.evaluate((next) => globalThis.setChoosersDisabled(next), disabled);

    await t.test("disabled select closes without changing the logical value", async () => {
      const page = await load();
      const trigger = page.getByRole("combobox", { name: "Prompt field" });
      await trigger.click();
      const list = page.getByRole("listbox");
      const topic = list.getByRole("option", { name: "Topic", exact: true });
      await topic.waitFor();
      await disable(page, true);
      await page.waitForFunction(
        () => document.querySelector('[aria-label="Prompt field"]').disabled,
      );
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      await list.waitFor({ state: "hidden" });
      assert.equal(await page.getByTestId("choice").innerText(), "default");
      await disable(page, false);
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");

      await page.getByText("Prompt field", { exact: true }).click();
      assert.equal(await trigger.evaluate((node) => node.labels?.[0]?.textContent), "Prompt field");
      assert.equal(
        await trigger.evaluate(
          (node) =>
            node === document.activeElement || node.getAttribute("aria-expanded") === "true",
        ),
        true,
      );
      if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.press("Enter");
      await topic.click();
      assert.equal(await page.getByTestId("choice").innerText(), "topic");
      await trigger.click();
      await list.getByRole("option", { name: "Default", exact: true }).click();
      assert.equal(await page.getByTestId("choice").innerText(), "default");
      await page.close();
    });

    await t.test("disabled suggestions stay closed after reenabling", async () => {
      const page = await load();
      const trigger = page.getByRole("button", { name: "Choose ref" });
      const search = page.getByRole("combobox", { name: "Search refs" });
      await trigger.click();
      await search.waitFor();
      await disable(page, true);
      await search.waitFor({ state: "hidden" });
      await disable(page, false);
      await page.waitForFunction(
        () => !document.querySelector('[aria-label="Choose ref"]').disabled,
      );
      assert.equal(await trigger.getAttribute("aria-expanded"), "false");
      assert.equal(await page.getByTestId("text").innerText(), "");
      await page.close();
    });

    await t.test(
      "touch leaves search unfocused and physical keyboard moves focus into search",
      async () => {
        const page = await load({
          viewport: { width: 390, height: 600 },
          isMobile: true,
          hasTouch: true,
        });
        const trigger = page.getByRole("button", { name: "Choose ref" });
        const search = page.getByRole("combobox", { name: "Search refs" });
        await trigger.tap();
        await search.waitFor();
        assert.equal(await search.evaluate((node) => node === document.activeElement), false);
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "hidden" });
        await trigger.press("Enter");
        await search.waitFor();
        assert.equal(await search.evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        assert.equal(await page.getByTestId("text").innerText(), "topic");
        await page.close();
      },
    );
  },
);
