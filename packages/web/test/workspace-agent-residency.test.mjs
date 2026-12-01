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

test(
  "only the unreferenced local workspace is suggested for release after the existing warm period",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.clock.install();
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/workspace-agent-residency.html?leasesOnly`,
    );
    const enter = () => page.getByRole("button", { name: "Return to workspaces" }).click();
    const leave = () => page.getByRole("button", { name: "Leave workspaces" }).click();
    const lease = page.getByTestId("workspace-lease");
    const keys = async () => {
      await page.getByRole("button", { name: "List idle suggestions" }).click();
      return page.getByTestId("idle-suggestions").textContent();
    };
    await enter();
    await lease.waitFor();
    await leave();
    await lease.waitFor({ state: "detached" });
    await page.clock.fastForward(90_000);
    await enter();
    await lease.waitFor();
    await page.clock.fastForward(181_000);
    assert.equal(await keys(), "");
    await leave();
    await lease.waitFor({ state: "detached" });
    await page.clock.fastForward(181_000);
    assert.equal(await keys(), "fixture-local");
  },
);
