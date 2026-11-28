import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "searches beyond the complete Diff cache and opens original gallery images",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const base = `http://127.0.0.1:${port}/test/fixtures`;
    const page = await browser.newPage();
    await page.goto(base + "/git-file-operations.html?many&live");
    await page.getByTestId("git-file-stage-all").waitFor();
    await page.evaluate(() => {
      globalThis.__gitFiles.holdSearch();
      globalThis.__gitFiles.search("after");
    });
    await page.waitForFunction(() => {
      const count = Number(globalThis.__gitFiles.matchCount());
      return count >= 4 && count < 50;
    });
    await page.evaluate(() => globalThis.__gitFiles.findIndex(2));
    await page
      .locator('[data-git-pane-change-virtual-row][data-index="2"] diffs-container')
      .waitFor();
    await page.evaluate(() => globalThis.__gitFiles.releaseSearch());
    await page.waitForFunction(() => globalThis.__gitFiles.matchCount() === "50");
    assert.equal(await page.evaluate(() => globalThis.__gitFiles.metrics().diffCount), 50);
    await page.evaluate(() => globalThis.__gitFiles.search("never-exists"));
    await page.waitForFunction(() => globalThis.__gitFiles.matchCount() === "0");
    await page.close();

    for (const width of [1280, 390]) {
      const gallery = await browser.newPage({ viewport: { width, height: 800 } });
      await gallery.goto(
        base + "/image-markup.html?workspace-images" + (width === 1280 ? "&binary" : ""),
      );
      const thumbnail = gallery.locator("[data-markdown-image]").first();
      await gallery.waitForFunction(
        () => document.querySelector("[data-markdown-image]")?.naturalWidth > 0,
      );
      assert.ok(await thumbnail.evaluate((img) => img.naturalWidth < 2400));
      await thumbnail.click();
      const original = gallery.getByRole("dialog").locator("img");
      await gallery.waitForFunction(
        () => document.querySelector("[role=dialog] img")?.naturalWidth === 2400,
      );
      assert.equal(await original.evaluate((img) => img.naturalHeight), 800);
      await gallery.keyboard.press("ArrowRight");
      await gallery.waitForFunction(
        () => document.querySelector("[role=dialog] img")?.naturalWidth === 3200,
      );
      await gallery.keyboard.press("Escape");
      await gallery.getByRole("dialog").waitFor({ state: "hidden" });
      await gallery.close();
    }
  },
);
