import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "MCP probe configuration: edit, JSON, save, reopen, clear and validate on desktop and mobile",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`viewport ${width}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        t.after(() => page.close());
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/mcp-version-probe.html`, {
          timeout: 60_000,
        });
        const probe = page.getByRole("spinbutton", {
          name: "版本协商探测超时（毫秒）",
          exact: true,
        });
        await probe.waitFor();
        await probe.fill("15000");
        await page.getByRole("spinbutton", { name: "启动超时（毫秒）", exact: true }).fill("40000");
        const switchMode = page.getByRole("button", { name: "切换编辑模式" });
        await switchMode.click();
        const json = page.locator("textarea");
        assert.equal(JSON.parse(await json.inputValue()).fixture.versionProbeTimeoutMs, 15000);
        await switchMode.click();
        assert.equal(await probe.inputValue(), "15000");
        const save = page.getByRole("button", { name: "保存", exact: true });
        await save.click();
        await page.waitForFunction(() =>
          document
            .querySelector('[data-testid="saved"]')
            .textContent.includes('"versionProbeTimeoutMs":15000'),
        );
        assert.equal(await probe.inputValue(), "15000");
        const bounds = await probe.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
        for (const invalid of ["0", "-1", "1.5"]) {
          await probe.fill(invalid);
          assert.equal(await save.isDisabled(), true);
          assert.equal(await probe.getAttribute("aria-invalid"), "true");
        }
        await probe.fill("");
        await save.click();
        await page.waitForFunction(() => {
          const text = document.querySelector('[data-testid="saved"]').textContent;
          return text && !("versionProbeTimeoutMs" in JSON.parse(text));
        });
        assert.equal(await probe.inputValue(), "");
        await switchMode.click();
        await json.fill(
          '{"fixture":{"type":"stdio","command":"fixture","versionProbeTimeoutMs":1.5}}',
        );
        assert.equal(await save.isDisabled(), true);
        assert.deepEqual(errors, []);
      });
    }
  },
);
