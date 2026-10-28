import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("新建任务仅在目录不可用时显示原因提示，不生成空气泡", { timeout: 120_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 390]) {
    const english = width === 390;
    for (const unavailable of [false, true]) {
      await t.test(`${width}px / ${unavailable ? "unavailable" : "available"}`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          const query = new URLSearchParams();
          if (english) {
            query.set("english", "");
            query.set("light", "");
          }
          if (unavailable) query.set("unavailable", "");
          await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-file-tree.html?${query}`);
          const create = page.getByTestId("task-new-button");
          await create.waitFor();
          await create.hover();
          // 等一帧提交 Radix 的 pointer-open，再判定没有 portal，避免同步检查漏掉空气泡。
          await page.evaluate(() => new Promise(requestAnimationFrame));
          if (unavailable) {
            const hint = page.getByRole("tooltip");
            await hint.waitFor();
            assert.match(
              await hint.innerText(),
              english ? /unavailable|missing|directory/i : /目录|不可用/,
            );
          } else {
            assert.equal(await page.locator('[data-slot="tooltip-content"]').count(), 0);
          }
          await create.click({ force: unavailable });
          assert.equal(
            await page.evaluate(() => globalThis.__sidebarFiles.facts.newTasks),
            unavailable ? 0 : 1,
          );
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  }
});
