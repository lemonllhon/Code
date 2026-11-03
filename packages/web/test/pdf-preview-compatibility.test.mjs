import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "mobile PDF preview renders without native Promise.withResolvers",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (["warning", "error"].includes(message.type())) t.diagnostic(message.text());
    });
    await page.addInitScript(() => Reflect.deleteProperty(Promise, "withResolvers"));
    let workerPatched = false;
    await page.route(/\/pdf\.worker\.min\.mjs$/, async (route) => {
      const response = await route.fetch();
      workerPatched = true;
      await route.fulfill({
        response,
        body: 'Reflect.deleteProperty(Promise, "withResolvers");\n' + (await response.text()),
      });
    });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/pdf-preview-compatibility.html`);
    await page.getByRole("button", { name: "Open PDF" }).tap();
    try {
      await page.waitForFunction(() => {
        const canvas = document.querySelector(".react-pdf__Page canvas");
        return canvas?.getContext("2d")?.getImageData(0, 0, 1, 1).data[3] === 255;
      });
    } catch (error) {
      throw new Error(
        `PDF page did not render. ${errors.join("\n")} ${await page.locator("body").innerText()}`,
        {
          cause: error,
        },
      );
    }
    assert.ok(workerPatched);
    assert.deepEqual(errors, []);
  },
);
