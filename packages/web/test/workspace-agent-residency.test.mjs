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
    await page.clock.fastForward(601_000);
    assert.equal(await keys(), "fixture-local");
  },
);

test(
  "expediteIdleWorkspaceReclaim and evictWorkspaceConnection bypass 10-minute keep-warm without touching remote attachments",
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
    const expedite = () => page.getByRole("button", { name: "Expedite idle reclaim" }).click();
    const evict = () => page.getByRole("button", { name: "Evict local connection" }).click();
    const lease = page.getByTestId("workspace-lease");
    const keys = async () => {
      await page.getByRole("button", { name: "List idle suggestions" }).click();
      return page.getByTestId("idle-suggestions").textContent();
    };
    const waitForKeys = async (expected) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if ((await keys()) === expected) return;
      }
      assert.equal(await keys(), expected);
    };

    // Case 1: already in keep-warm (refCount === 0) -> expedite flushes immediately without 600s wait.
    await enter();
    await lease.waitFor();
    await leave();
    await lease.waitFor({ state: "detached" });
    assert.equal(await keys(), "");
    await expedite();
    await waitForKeys("fixture-local");

    // Case 2: still mounted (refCount > 0) when expedited -> reclaims immediately upon unmount.
    await enter();
    await lease.waitFor();
    await expedite();
    assert.equal(await keys(), "fixture-local");
    await leave();
    await lease.waitFor({ state: "detached" });
    await waitForKeys("fixture-local,fixture-local");

    // Case 3: permanent deletion eviction cancels keep-warm and disposes without idle probe.
    await enter();
    await lease.waitFor();
    await evict();
    await leave();
    await lease.waitFor({ state: "detached" });
    await page.clock.fastForward(601_000);
    assert.equal(await keys(), "fixture-local,fixture-local");
  },
);

test(
  "local warm pool caps zero-reference workspaces at 3 LRU entries and cold prewarm gate settles after 200ms",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.clock.install();
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/workspace-agent-residency.html?leasesOnly`,
    );
    // Initial boot workspace settles immediately with 0ms delay.
    assert.equal(await page.getByTestId("cold-prewarm-state").textContent(), "boot-ws:true");

    // Rapid sweep across cold workspaces does not settle intermediate tab within 200ms window.
    await page.getByRole("button", { name: "Switch sweep-a" }).click();
    assert.equal(await page.getByTestId("cold-prewarm-state").textContent(), "sweep-a:false");
    await page.clock.fastForward(80);
    await page.getByRole("button", { name: "Switch sweep-b" }).click();
    assert.equal(await page.getByTestId("cold-prewarm-state").textContent(), "sweep-b:false");
    await page.clock.fastForward(150);
    assert.equal(await page.getByTestId("cold-prewarm-state").textContent(), "sweep-b:false");
    await page.clock.fastForward(60);
    assert.equal(await page.getByTestId("cold-prewarm-state").textContent(), "sweep-b:true");

    // Cycling 4 idle local workspaces immediately evicts the oldest (warm-1) while keeping 3 warm.
    await page.getByRole("button", { name: "Cycle four warm workspaces" }).click();
    const deadline = Date.now() + 5_000;
    let suggestions = "";
    while (Date.now() < deadline) {
      await page.getByRole("button", { name: "List idle suggestions" }).click();
      suggestions = (await page.getByTestId("idle-suggestions").textContent()) ?? "";
      if (suggestions === "warm-1") break;
    }
    assert.equal(suggestions, "warm-1");
  },
);
