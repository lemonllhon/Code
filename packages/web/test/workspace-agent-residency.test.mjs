import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "closing and reopening a project does not let a warm pane restart its retired Agent",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/workspace-agent-residency.html`);
    await page.getByTestId("subscription").getByText("sub-1").waitFor();
    // Host 可以在 React release 清理前先发 unavailable，拖尾的重连仍要被取消。
    await page.getByRole("button", { name: "Close project" }).click();
    await page.getByTestId("subscription").waitFor({ state: "detached" });
    await page.clock.runFor(1_000);
    await page.getByRole("button", { name: "Count subscriptions" }).click();
    assert.equal(await page.getByTestId("requests").textContent(), "1");
    await page.getByRole("button", { name: "Open project" }).click();
    await page.getByTestId("subscription").getByText("sub-2").waitFor();
  },
);
