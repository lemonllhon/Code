import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "提交文件范围使用 Host 实际谱系，失效 actor 不再阻断，真实读取失败保持关闭",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390])
      for (const remote of [false, true]) {
        await t.test(
          `${width}px ${remote ? "remote replayable" : "desktop continuous"}`,
          async () => {
            const page = await browser.newPage({ viewport: { width, height: 820 } });
            page.setDefaultTimeout(10_000);
            try {
              await page.goto(
                `http://127.0.0.1:${port}/test/fixtures/session-commit-scope.html${remote ? "?remote" : ""}`,
              );
              await page.waitForFunction(
                () =>
                  document.querySelector("output")?.textContent.split(",").sort().join(",") ===
                  "actor.ts,nested.ts,root.ts",
              );
              const metrics = await page.evaluate(() => window.__scope.metrics());
              assert.equal(metrics.reads.includes("missing-actor"), false);
              assert.equal(metrics.reads.includes("nested-actor"), true);
              for (const request of metrics.directories) {
                assert.equal(request.workspacePath, "/origin");
                assert.equal(request.workspaceIdentity, "origin-identity");
                assert.equal(request.remoteSessionId, remote ? "remote-fixture" : undefined);
              }
              await page.evaluate(() => window.__scope.fail());
              await page.waitForFunction(() => document.querySelector("output").textContent === "");
              assert.equal(await page.getByRole("button").isDisabled(), true);
              await page.reload();
              await page.waitForFunction(() =>
                document.querySelector("output")?.textContent.includes("actor.ts"),
              );
              await page.evaluate(() => window.__scope.unsupported());
              await page.waitForFunction(
                () => document.querySelector("output")?.textContent === "",
              );
              assert.equal(
                await page.getByRole("button").isDisabled(),
                true,
                "old Host capability cannot be replaced by UI IDs",
              );
            } catch (error) {
              t.diagnostic(
                JSON.stringify(
                  await page.evaluate(() => ({
                    text: document.body.innerText,
                    metrics: window.__scope?.metrics(),
                  })),
                ),
              );
              throw error;
            } finally {
              await page.close();
            }
          },
        );
      }
  },
);
