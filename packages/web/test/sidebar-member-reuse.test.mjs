import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "member reuse stays under its source project through refresh and owner read failures",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(".artifacts/member-sidebar", { recursive: true });
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 1050 } });
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sets&member-reuse`,
      );
      const chat = page.getByText("Member checkout chat", { exact: true });
      await chat.waitFor();
      assert.equal(await chat.count(), 1);
      const project = chat.locator("xpath=ancestor::ul[2]");
      assert.match(await project.innerText(), /Edge standalone/);
      assert.doesNotMatch(await project.innerText(), /工作树记录尚未读取成功/);
      assert.equal(
        await page.getByText("这些会话的工作树记录尚未读取成功", { exact: true }).count(),
        0,
      );
      await chat.click();
      assert.equal(
        await page.evaluate(() => globalThis.__sidebarOrganization.facts.selected),
        "/fixture/backend:member-chat:",
      );
      await page.evaluate(() =>
        globalThis.__sidebarOrganization.setReadError(false, "Owner read failed"),
      );
      await page.getByTestId("sidebar-source-error").first().waitFor();
      assert.match(await project.innerText(), /Edge standalone/);
      assert.equal(await chat.count(), 1);
      await page.reload();
      await chat.waitFor();
      assert.match(await project.innerText(), /Edge standalone/);
      assert.equal(await chat.count(), 1);
      assert.equal(
        await page.getByText("这些会话的工作树记录尚未读取成功", { exact: true }).count(),
        0,
      );
      await page.screenshot({
        path: `.artifacts/member-sidebar/source-project-${width}.png`,
        fullPage: true,
      });
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
