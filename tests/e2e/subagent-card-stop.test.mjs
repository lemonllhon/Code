import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "vite";

test(
  "ordinary subagent cards isolate stop, ACK and terminal projection",
  { timeout: 180000 },
  async (t) => {
    const root = fileURLToPath(new URL("../../packages/ui/", import.meta.url));
    const cacheDir = await mkdtemp(join(tmpdir(), "lcode-subagent-card-"));
    const server = await createServer({
      root,
      cacheDir,
      configFile: fileURLToPath(new URL("../../packages/web/vite.config.ts", import.meta.url)),
      server: { host: "127.0.0.1", port: 0, hmr: false },
      optimizeDeps: { entries: ["fixtures/subagent-card-stop.html"] },
    });
    let browser;
    try {
      await server.listen();
      browser = await chromium.launch({ executablePath: process.env.LCODE_TEST_BROWSER_PATH });
      const url = server.resolvedUrls.local[0] + "fixtures/subagent-card-stop.html";
      for (const width of [1280, 320])
        await t.test(String(width), async () => {
          const mobile = width === 320;
          const page = await browser.newPage({
            viewport: { width, height: 800 },
            hasTouch: mobile,
          });
          const errors = [];
          page.on("pageerror", (error) => errors.push(error.message));
          const evidence = async (stage) => {
            const dir = process.env.LCODE_TEST_SCREENSHOTS;
            if (!dir) return;
            await mkdir(dir, { recursive: true });
            await page.screenshot({ path: join(dir, `subagent-${width}-${stage}.png`) });
          };
          try {
            await page.goto(url + (mobile ? "?zh" : ""));
            const card = (id) => page.locator('li[data-child-session-id="child-' + id + '"]');
            const stop = (id) =>
              card(id).getByRole("button", {
                name: mobile ? "停止 Task #" + id : "Stop Task #" + id,
                exact: true,
              });
            await card(47).waitFor();
            assert.equal(await stop(47).count(), 1, "targeted stop must exist");
            assert.equal(await stop(50).count(), 0);
            await evidence("initial");
            const box = await stop(47).boundingBox();
            assert.ok(box);
            if (mobile) await stop(47).tap();
            else await stop(47).press("Enter");
            assert.ok(await stop(47).isDisabled());
            // Repeat at the same physical target while the ACK is outstanding.
            if (mobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
            else await page.keyboard.press("Enter");
            await evidence("pending");
            assert.ok(await stop(48).isEnabled());
            assert.ok(await stop(49).isEnabled());
            await page.getByRole("button", { name: "Reject ACK" }).click();
            await card(47).getByRole("alert").waitFor();
            assert.equal(
              await card(47).getByRole("alert").innerText(),
              mobile ? "未确认停止，请检查任务状态。" : "Stop not confirmed. Check task status.",
            );
            await evidence("failed");
            assert.equal(await card(48).getByRole("alert").count(), 0);
            await stop(47).click();
            await page.getByRole("button", { name: "Accept ACK" }).click();
            assert.equal(await card(47).getAttribute("data-work-status"), "running");
            assert.ok(await stop(47).isDisabled());
            await evidence("accepted");
            await page.getByRole("button", { name: "Publish terminal" }).click();
            await card(47).waitFor({ state: "detached" });
            assert.ok(await stop(48).isEnabled());
            const command = JSON.stringify({
              type: "stopSubagentAttempt",
              payload: { workId: "agent-47", expectedAttempt: "attempt-47" },
              sessionId: "parent",
            });
            assert.deepEqual(JSON.parse(await page.locator("output").textContent()), [
              command,
              command,
            ]);
            await evidence("settled");
            assert.ok(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            );
            await page.goto(url + "?readonly");
            await card(47).waitFor();
            assert.equal(await card(47).getByRole("button").count(), 1, "detail only");
            assert.equal(await page.locator("output").textContent(), "[]");
            await evidence("readonly");
            assert.deepEqual(errors, []);
          } finally {
            await page.close();
          }
        });
    } finally {
      await browser?.close();
      await server.close();
      await rm(cacheDir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
