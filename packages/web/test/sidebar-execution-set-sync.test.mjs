import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "project additions keep old chats available and expose recoverable preparation on desktop and mobile",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sets${width === 390 ? "&english&theme=zai-light" : ""}`,
      );
      const set = page.getByTestId("sidebar-execution-set").filter({ hasText: "前后端登录联调" });
      const open = set.getByRole("button", { name: "前后端登录联调", exact: true });
      await open.waitFor();
      if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
      await page.evaluate(() => globalThis.__sidebarOrganization.updateExecutionSetProject());
      const edge = page.getByTestId("execution-set-repository").filter({ hasText: "edgetunnel" });
      await edge.waitFor();
      await edge.getByTestId("sidebar-source-error").hover();
      await page
        .getByRole("tooltip")
        .filter({ hasText: "/fixture/edgetunnel: dependency preparation failed" })
        .waitFor();
      await page.mouse.move(width - 10, 880);
      await set
        .getByRole("button", { name: width === 390 ? "More actions" : "更多操作", exact: true })
        .click();
      await page
        .getByRole("menuitem", {
          name: width === 390 ? "Continue preparing collaboration set" : "继续准备工作集",
          exact: true,
        })
        .click();
      await page.waitForFunction(
        () =>
          globalThis.__sidebarOrganization.executionSets()[0].projectContext.members.length === 3,
      );
      assert.equal(await edge.getByRole("button").first().isEnabled(), true);
      assert.equal(
        await page.getByRole("dialog").count(),
        0,
        "successful synchronization needs no confirmation",
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      const snapshot = await page.evaluate(
        () => globalThis.__sidebarOrganization.executionSets()[0],
      );
      assert.equal(snapshot.projectUpdate, undefined);
      assert.equal(snapshot.sessions[0].status, "attached");
      assert.equal(snapshot.repositories.length, 3);
      assert.deepEqual(
        snapshot.repositories.slice(0, 2).map((r) => r.bindingId),
        ["5".repeat(32), "6".repeat(32)],
      );
      if (process.env.LCODE_TEST_ARTIFACT_DIR) {
        await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.LCODE_TEST_ARTIFACT_DIR, `project-sync-${width}.png`),
          fullPage: true,
        });
      }
      await context.close();
    }
  },
);
