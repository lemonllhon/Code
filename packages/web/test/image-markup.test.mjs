import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "image markup draws, undoes and exports a separate PNG on desktop and touch",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const touch of [false, true]) {
      const page = await browser.newPage({
        viewport: { width: touch ? 390 : 1200, height: 750 },
        hasTouch: touch,
        acceptDownloads: true,
      });
      try {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/image-markup.html`);
        const toggle = page.getByRole("button", { name: "Annotate image", exact: true });
        await toggle.click();
        const canvas = page.getByLabel("Draw on image");
        await canvas.waitFor({ state: "visible" });
        const before = await canvas.evaluate((element) => element.toDataURL());
        const draw = async () => {
          if (touch) {
            await canvas.tap();
          } else {
            const box = await canvas.boundingBox();
            assert.ok(box);
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
            await page.mouse.up();
          }
        };
        await draw();
        assert.notEqual(await canvas.evaluate((element) => element.toDataURL()), before);
        await page.getByRole("button", { name: "Undo stroke" }).click();
        await canvas.waitFor({ state: "visible" });
        assert.ok((await canvas.evaluate((element) => element.toDataURL())) === before);
        await draw();
        if (!touch) {
          await page.getByRole("button", { name: "Copy annotated image" }).click();
          await page.waitForFunction(async () =>
            (await navigator.clipboard.read()).some((item) => item.types.includes("image/png")),
          );
        }
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Save annotated image" }).click();
        assert.equal((await download).suggestedFilename(), "Fixture-annotated.png");
        await toggle.click();
        await toggle.click();
        await canvas.waitFor({ state: "visible" });
        assert.ok((await canvas.evaluate((element) => element.toDataURL())) === before);
        await draw();
        const annotated = await canvas.evaluate((element) => element.toDataURL());
        await page.getByRole("button", { name: "Add to conversation" }).click();
        await page.getByRole("dialog").waitFor({ state: "hidden" });
        const draft = page.getByRole("img", { name: "Fixture-annotated.png" });
        await draft.waitFor();
        assert.ok(
          await draft.evaluate(async (img, expected) => {
            await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            canvas.getContext("2d").drawImage(img, 0, 0);
            return canvas.toDataURL() === expected;
          }, annotated),
        );
        assert.equal(
          await page.getByRole("textbox", { name: "Draft" }).inputValue(),
          "Keep this draft",
        );
      } finally {
        await page.close();
      }
    }
  },
);
