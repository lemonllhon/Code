import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "project and worktree child chats reorder in both directions without changing ownership",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
    page.setDefaultTimeout(7000);
    page.setDefaultNavigationTimeout(45000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sorting&child-sorting`,
    );
    await page.getByText("工作树子会话", { exact: true }).waitFor();
    const row = (id) => page.locator(`[data-task-item-key$=":${id}"]`);
    const order = (ids) =>
      page
        .locator("[data-task-item-key]:visible")
        .evaluateAll(
          (nodes, ids) =>
            nodes
              .map((node) => node.getAttribute("data-task-item-key").split(":").at(-1))
              .filter((id) => ids.includes(id)),
          ids,
        );
    const move = async (from, to, edge) => {
      const box = await row(to).boundingBox();
      await row(from).dragTo(row(to), {
        targetPosition: { x: 25, y: edge === "after" ? box.height - 3 : 3 },
      });
    };
    const waitOrder = async (ids) =>
      page.waitForFunction((ids) => {
        const actual = [...document.querySelectorAll("[data-task-item-key]")]
          .filter((node) => node.getClientRects().length)
          .map((node) => node.getAttribute("data-task-item-key").split(":").at(-1))
          .filter((id) => ids.includes(id));
        return JSON.stringify(actual) === JSON.stringify(ids);
      }, ids);
    const before = await page.evaluate(() => ({
      tasks: globalThis.__sidebarOrganization.tasks(),
      snapshot: globalThis.__sidebarOrganization.snapshot(),
    }));
    assert.deepEqual(await order(["local", "second"]), ["second", "local"]);
    await move("local", "second", "before");
    await waitOrder(["local", "second"]);
    await move("local", "second", "after");
    await waitOrder(["second", "local"]);
    await move("child", "root-a", "after");
    await waitOrder(["root-a", "child"]);
    await move("root-a", "child", "after");
    await waitOrder(["child", "root-a"]);
    await page.getByTestId("sidebar-organize").hover();
    await page.getByRole("menuitem", { name: "撤销整理", exact: true }).click();
    await waitOrder(["root-a", "child"]);
    await move("root-a", "child", "after");
    await waitOrder(["child", "root-a"]);
    await move("remote-tree", "remote-tree-child", "before");
    await waitOrder(["remote-tree", "remote-tree-child"]);
    await move("remote-tree", "remote-tree-child", "after");
    await waitOrder(["remote-tree-child", "remote-tree"]);
    await page.evaluate(() => globalThis.__sidebarOrganization.touchTask("root-a"));
    await page.getByText("工作树主会话（活动更新）", { exact: true }).waitFor();
    await waitOrder(["child", "root-a"]);
    await page.reload();
    await row("local").waitFor();
    await waitOrder(["second", "local"]);
    await waitOrder(["child", "root-a"]);
    await waitOrder(["remote-tree-child", "remote-tree"]);
    const after = await page.evaluate(() => ({
      tasks: globalThis.__sidebarOrganization.tasks(),
      snapshot: globalThis.__sidebarOrganization.snapshot(),
      calls: globalThis.__sidebarOrganization.calls,
    }));
    assert.deepEqual(after.snapshot.sections, before.snapshot.sections);
    assert.deepEqual(
      after.tasks.map((task) => [
        task.taskId,
        task.workspacePath,
        task.workspaceIdentity,
        task.executionBindingId,
      ]),
      before.tasks.map((task) => [
        task.taskId,
        task.workspacePath,
        task.workspaceIdentity,
        task.executionBindingId,
      ]),
    );
    assert.ok(after.snapshot.rootOrders.some((ref) => ref.kind === "task"));
    await mkdir(".artifacts/sidebar-child-sorting", { recursive: true });
    await page.screenshot({
      path: ".artifacts/sidebar-child-sorting/manual-children.png",
      animations: "disabled",
    });
    const stable = after.snapshot;
    await move("local", "child", "before");
    assert.deepEqual(
      await page.evaluate(() => globalThis.__sidebarOrganization.snapshot()),
      stable,
      "different natural parents must reject reordering",
    );
    await move("remote-tree", "child", "before");
    assert.deepEqual(
      await page.evaluate(() => globalThis.__sidebarOrganization.snapshot()),
      stable,
      "same-path remote and local bindings must stay isolated",
    );
    await page.getByTestId("sidebar-organize").hover();
    await page.getByRole("menuitem", { name: "排序与布局", exact: true }).hover();
    await page.getByRole("menuitem", { name: "最近创建", exact: true }).click();
    await waitOrder(["local", "second"]);
    await waitOrder(["root-a", "child"]);
    await page.waitForFunction(
      () =>
        !globalThis.__sidebarOrganization.snapshot().rootOrders.some((ref) => ref.kind === "task"),
    );
    await mkdir(".artifacts/sidebar-child-sorting", { recursive: true });
    await page.screenshot({
      path: ".artifacts/sidebar-child-sorting/children.png",
      animations: "disabled",
    });
    assert.deepEqual(errors, []);
  },
);

test(
  "standalone worktree aliases and execution-set child chats preserve manual order",
  { timeout: 150000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const query of ["standalone", "sets"]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sorting&child-sorting&${query}`,
      );
      const ids = query === "sets" ? [`chat-${"a".repeat(32)}`, "set-child"] : ["root-a", "child"];
      const row = (id) => page.locator(`[data-task-item-key$=":${id}"]`);
      await row(ids[0]).waitFor();
      await row(ids[1]).waitFor();
      const waitOrder = (expected) =>
        page.waitForFunction((ids) => {
          const actual = [...document.querySelectorAll("[data-task-item-key]")]
            .filter((node) => node.getClientRects().length)
            .map((node) => node.getAttribute("data-task-item-key").split(":").at(-1))
            .filter((id) => ids.includes(id));
          return JSON.stringify(actual) === JSON.stringify(ids);
        }, expected);
      const ownership = (tasks) =>
        tasks.map((task) => [
          task.taskId,
          task.workspacePath,
          task.workspaceIdentity,
          task.executionBindingId,
          task.executionSetRef?.executionSetId,
        ]);
      const tasks = ownership(await page.evaluate(() => globalThis.__sidebarOrganization.tasks()));
      for (const edge of ["after", "before"]) {
        const box = await row(ids[1]).boundingBox();
        await row(ids[0]).dragTo(row(ids[1]), {
          targetPosition: { x: 25, y: edge === "after" ? box.height - 3 : 3 },
        });
        await waitOrder(edge === "after" ? [ids[1], ids[0]] : ids);
      }
      await page.reload();
      await row(ids[0]).waitFor();
      await waitOrder(ids);
      assert.deepEqual(
        ownership(await page.evaluate(() => globalThis.__sidebarOrganization.tasks())),
        tasks,
      );
      await page.close();
    }
  },
);
