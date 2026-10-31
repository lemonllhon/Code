import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "single resource navigation gives immediate creation feedback and retains other resources",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`${width}px`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 850 } });
        page.setDefaultTimeout(10000);
        const errors = [];
        page.on("console", async (message) => {
          if (message.type() === "error") {
            for (const argument of message.args()) {
              const detail = await argument
                .evaluate(
                  (value) =>
                    value?.stack ??
                    (typeof value === "object" ? JSON.stringify(value) : String(value)),
                )
                .catch(() => "");
              t.diagnostic(String(detail));
            }
          }
        });
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/side-pane-recovery.html${width === 390 ? "?english" : ""}`,
            { waitUntil: "domcontentloaded", timeout: 30000 },
          );
          await page.waitForFunction(
            () => window.__sideRecovery?.metrics().subscribeAttempts === 1,
          );
          await page.evaluate(() => window.__sideRecovery.ready());
          await page.waitForFunction(() => window.__sideRecovery.metrics().path);
          await page.getByRole("button", { name: "打开 Git 和计划", exact: true }).click();
          const panel = page.locator("[data-workspace-side-pane-panel]");
          const nav = panel.getByTestId("side-pane-resource-navigation");
          const plan = page.locator('[data-plan-detail-tool-call-id="plan-A"]');
          await plan.waitFor();
          const original = await plan.elementHandle();
          const height = (await nav.boundingBox()).height;
          const tabs = panel.locator("[data-side-pane-tab-id]");
          await tabs.first().click();
          assert.equal((await nav.boundingBox()).height, height);
          assert.equal(await panel.locator("[data-side-pane-add-tab-trigger]").count(), 1);
          await tabs.first().focus();
          await page.keyboard.press("End");
          await page.waitForFunction(
            () =>
              Array.from(document.querySelectorAll("[data-side-pane-tab-id]"))
                .at(-1)
                ?.getAttribute("aria-selected") === "true",
          );
          assert.equal(await tabs.last().getAttribute("aria-selected"), "true");
          await page.keyboard.press("Home");
          await page.waitForFunction(
            () =>
              document.querySelector("[data-side-pane-tab-id]")?.getAttribute("aria-selected") ===
              "true",
          );
          assert.equal(await tabs.first().getAttribute("aria-selected"), "true");
          const switchingSamples = await tabs.evaluateAll(async (elements) => {
            const samples = [];
            for (let i = 0; i < 30; i++) {
              const target = elements[(i + 1) % 2];
              const start = performance.now();
              await new Promise((resolve) => {
                const observer = new MutationObserver(() => {
                  if (target.getAttribute("data-state") !== "active") return;
                  observer.disconnect();
                  requestAnimationFrame(resolve);
                });
                observer.observe(target, { attributes: true });
                target.click();
              });
              samples.push(performance.now() - start);
            }
            return samples.sort((a, b) => a - b);
          });
          t.diagnostic(`${width}px warm switch p95 ${switchingSamples[28].toFixed(1)}ms`);
          assert.ok(switchingSamples[28] <= 100);
          const creationSamples = await page.evaluate(async () => {
            const samples = [];
            for (let i = 0; i < 30; i++) {
              const id = `feedback-${i}`;
              const start = performance.now();
              await new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                  observer.disconnect();
                  reject(new Error("Creation feedback was not rendered"));
                }, 500);
                const observer = new MutationObserver(() => {
                  const pending = document.querySelector(`[data-side-chat-command="${id}"]`);
                  if (!pending || pending.getAttribute("data-creation-status") !== "creating")
                    return;
                  observer.disconnect();
                  clearTimeout(timeout);
                  requestAnimationFrame(resolve);
                });
                observer.observe(document.body, {
                  subtree: true,
                  childList: true,
                  attributes: true,
                });
                window.__sideRecovery.createSide(id);
              });
              samples.push(performance.now() - start);
              await window.__sideRecovery.closeSide(id);
              window.__sideRecovery.settleSide(id);
              await new Promise(requestAnimationFrame);
            }
            return samples.sort((a, b) => a - b);
          });
          t.diagnostic(`${width}px creation feedback p95 ${creationSamples[28].toFixed(1)}ms`);
          assert.ok(creationSamples[28] <= 100);
          await page.evaluate(() => window.__sideRecovery.createSide("pending-one"));
          const pending = panel.getByTestId("side-chat-creation");
          await pending.waitFor();
          assert.equal(await pending.getAttribute("data-creation-status"), "creating");
          const themes = await page.evaluate(() => window.__sideRecovery.themes);
          for (const theme of themes) {
            await page.evaluate((value) => window.__sideRecovery.theme(value), theme);
            assert.equal(await nav.count(), 1);
            assert.ok((await nav.boundingBox()).width > 0);
          }
          await page.evaluate(() => {
            window.__sideRecovery.theme("zai-light");
            document.documentElement.style.setProperty("--ui-font-size", "20px");
          });
          const large = await tabs.last().evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const text = element
              .querySelector("[data-side-pane-tab-title]")
              .getBoundingClientRect();
            return {
              top: rect.top,
              bottom: rect.bottom,
              textTop: text.top,
              textBottom: text.bottom,
            };
          });
          assert.ok(
            large.textTop >= large.top - 1 && large.textBottom <= large.bottom + 1,
            `large text is not clipped: ${JSON.stringify(large)}`,
          );
          await page.evaluate(() =>
            document.documentElement.style.removeProperty("--ui-font-size"),
          );
          const screenshotDir = new URL("../artifacts/side-chat-navigation/", import.meta.url);
          await mkdir(screenshotDir, { recursive: true });
          await page.evaluate(async () => {
            await Promise.all(
              document
                .getAnimations()
                .filter((animation) =>
                  Number.isFinite(animation.effect?.getComputedTiming().endTime),
                )
                .map((animation) => animation.finished.catch(() => {})),
            );
          });
          assert.equal(
            await panel.locator('[data-side-pane-tab-id][data-state="active"]').count(),
            1,
          );
          await page.screenshot({ path: fileURLToPath(new URL(`${width}.png`, screenshotDir)) });
          await page.evaluate(() => window.__sideRecovery.createSide("pending-one"));
          assert.equal(await tabs.count(), 3);
          await tabs.nth(1).click();
          await plan.waitFor();
          assert.equal(await original.evaluate((node) => node.isConnected), true);
          assert.equal((await nav.boundingBox()).height, height);
          await tabs.last().click();
          await page.evaluate(() => window.__sideRecovery.uncertainSide("pending-one"));
          await pending.locator('[role="status"]').waitFor();
          assert.equal(await pending.getAttribute("data-creation-status"), "unconfirmed");
          await tabs.last().getByRole("button").click();
          await pending.waitFor({ state: "detached" });
          await page.evaluate(() => window.__sideRecovery.resolveSide("pending-one"));
          await page.waitForFunction(() => window.__sideRecovery.metrics().tabs.length === 2);
          assert.equal(await tabs.count(), 2);
          assert.equal(
            await page.evaluate(() => window.__sideRecovery.metrics().closedSideSessions),
            1,
          );
          assert.equal(await original.evaluate((node) => node.isConnected), true);
          await page.evaluate(() => {
            window.__sideRecovery.createSide("ready-one");
            window.__sideRecovery.resolveSide("ready-one");
          });
          const child = panel.locator('[data-session-id="child-fixture"]');
          await child.waitFor().catch(async (error) => {
            t.diagnostic(
              JSON.stringify(
                await page.evaluate(() => ({
                  metrics: window.__sideRecovery.metrics(),
                  error: window.__sessionRefresh?.error,
                  text: document.body.innerText.slice(-1000),
                })),
              ),
            );
            throw error;
          });
          const editor = child.locator('[contenteditable="true"]').first();
          await editor.fill("Retained side conversation draft");
          const originalEditor = await editor.elementHandle();
          await tabs.nth(1).click();
          await plan.waitFor();
          await tabs.last().click();
          await child.waitFor();
          assert.equal(await originalEditor.evaluate((node) => node.isConnected), true);
          assert.match(await editor.innerText(), /Retained side conversation draft/);
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  },
);
