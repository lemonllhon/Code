import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "many settings and pet consumers share notifications and preserve source readback",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/renderer-resource-warnings.html`);
    const settled = () =>
      page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('[data-testid^="settings-"]')];
        return rows.length === 17 && rows.every((row) => row.dataset.loading === "false");
      });
    const state = () => page.evaluate(() => globalThis.__resourceWarnings.state());
    await settled();
    assert.equal(
      (await state()).listeners,
      1,
      "settings/pet hook count must not increase native listeners",
    );
    assert.deepEqual((await state()).reads, { local: 1, remote: 1 });
    await page.evaluate(() => globalThis.__resourceWarnings.notify());
    await page.getByTestId("settings-0").getByText("local-1", { exact: false }).waitFor();
    await settled();
    assert.deepEqual((await state()).reads, { local: 2, remote: 2 });
    assert.match(await page.getByTestId("settings-16").textContent(), /remote-1/);

    await page.evaluate(() => globalThis.__resourceWarnings.hold());
    await page.getByRole("button", { name: "Refresh settings", exact: true }).click();
    await page.waitForFunction(() => globalThis.__resourceWarnings.state().pending === 1);
    await page.evaluate(() => globalThis.__resourceWarnings.notify());
    await page.evaluate(() => globalThis.__resourceWarnings.release());
    await settled();
    assert.match(await page.getByTestId("settings-0").textContent(), /local-2/);
    assert.deepEqual((await state()).reads, { local: 4, remote: 3 });

    await page.evaluate(() => {
      globalThis.__resourceWarnings.fail(true);
      globalThis.__resourceWarnings.notify();
    });
    await page.waitForFunction(
      () => document.querySelector('[data-testid="settings-0"]').dataset.error === "true",
    );
    assert.match(await page.getByTestId("settings-0").textContent(), /local-2/);
    await page.evaluate(() => {
      globalThis.__resourceWarnings.fail(false);
      globalThis.__resourceWarnings.notify();
    });
    await settled();
    assert.match(await page.getByTestId("settings-0").textContent(), /local-4/);

    for (let cycle = 0; cycle < 3; cycle++) {
      await page.getByRole("button", { name: "Toggle consumers" }).click();
      await page.waitForFunction(() => globalThis.__resourceWarnings.state().listeners === 0);
      await page.getByRole("button", { name: "Toggle consumers" }).click();
      await settled();
      assert.equal((await state()).listeners, 1);
    }
    assert.deepEqual(errors, []);
  },
);

test(
  "all file display surfaces request only shipped SVGs and follow reused rows",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    t.after(() => page.close());
    const iconFailures = [];
    page.on("response", (response) => {
      if (response.url().includes("/material-icons/") && response.status() >= 400)
        iconFailures.push(response.url());
    });
    page.on("requestfailed", (request) => {
      if (request.url().includes("/material-icons/")) iconFailures.push(request.url());
    });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/renderer-resource-warnings.html`);
    const images = page.getByTestId("file-icons").locator("img");
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-testid="file-icons"] img')].every(
        (img) => img.complete && img.naturalWidth > 0,
      ),
    );
    assert.equal(await images.count(), 48);
    assert.deepEqual(iconFailures, []);
    for (const expected of ["typescript", "mermaid"]) {
      await page.getByRole("button", { name: "Replace file" }).click();
      await page.waitForFunction(
        (name) =>
          [...document.querySelectorAll('[data-testid="file-icons"] li:first-child img')].every(
            (img) => img.src.endsWith(`/${name}.svg`) && img.complete && img.naturalWidth > 0,
          ),
        expected,
      );
    }
    assert.deepEqual(iconFailures, []);
  },
);
