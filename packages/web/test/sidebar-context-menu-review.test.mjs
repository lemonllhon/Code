import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
import {
  assertPermanentDeleteDialogHierarchy,
  assertPermanentDeleteMenuDistinction,
} from "./permanent-task-delete-hierarchy.mjs";

const menuItem = (page, name) => page.getByRole("menuitem", { name, exact: true });
const taskRow = (page, title) =>
  page.locator("[data-task-item-key]").filter({ has: page.getByText(title, { exact: true }) });
async function openMenu(page, title, touch = false) {
  await page.locator('[data-slot="context-menu-content"]').waitFor({ state: "detached" });
  const row = taskRow(page, title);
  if (touch) {
    await row.tap();
    await row.getByRole("button", { name: "更多", exact: true }).tap();
  } else await row.click({ button: "right" });
}

async function assertLockMenu(page, locked, pinned = false) {
  const lock = locked ? "解锁任务" : "上锁任务";
  const pin = pinned ? "取消置顶任务" : "置顶任务";
  await menuItem(page, pin).waitFor();
  const labels = await page.getByRole("menuitem").allTextContents();
  assert.equal(labels[labels.indexOf(pin) - 1], lock, `菜单顺序: ${labels.join(" | ")}`);
  for (const label of ["归档任务", "彻底删除任务"]) {
    const action = menuItem(page, label);
    if (locked) assert.equal(await action.count(), 0, label);
    else assert.ok(await action.isEnabled(), label);
  }
}

for (const width of [1280, 390]) {
  test(
    `task deletion lock protects only the selected chat at ${width}px`,
    { timeout: 120000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const touch = width === 390;
      const page = await browser.newPage({
        viewport: { width, height: 1000 },
        isMobile: touch,
        hasTouch: touch,
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html${touch ? "" : "?desktop=1"}`,
      );
      const title = "本地项目会话";
      const row = taskRow(page, title);
      const more = row.getByRole("button", { name: "更多", exact: true });
      const archive = row.getByRole("button", { name: "归档任务", exact: true });
      await openMenu(page, title, touch);
      await assertLockMenu(page, false);
      if (touch) {
        await menuItem(page, "上锁任务").click();
      } else {
        await page.keyboard.press("Escape");
        await page.locator('[data-slot="context-menu-content"]').waitFor({ state: "detached" });
        await row.hover();
        const lock = row.getByRole("button", { name: "上锁任务", exact: true });
        const pin = row.getByRole("button", { name: "置顶任务", exact: true });
        await pin.waitFor();
        const [lockBox, pinBox] = await Promise.all([lock.boundingBox(), pin.boundingBox()]);
        assert.ok(
          lockBox && pinBox && lockBox.x + lockBox.width <= pinBox.x,
          "行内锁按钮位于置顶按钮前",
        );
        await lock.click();
      }
      await page.waitForFunction(
        () =>
          globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === "local")
            ?.locked === true,
      );

      await openMenu(page, "独立讨论", touch);
      await assertLockMenu(page, false);
      await page.keyboard.press("Escape");
      await page.locator('[data-slot="context-menu-content"]').waitFor({ state: "detached" });

      // 锁只防误删；仍可进入会话。等“更多”挂载，避免把未显示操作栏误判为隐藏归档。
      if (touch) await row.getByText(title, { exact: true }).tap();
      else await row.getByText(title, { exact: true }).click();
      await page.waitForFunction(
        () => globalThis.__sidebarOrganization.facts.selected === "/fixture/repo:local:",
      );
      if (!touch) await row.hover();
      await more.waitFor();
      assert.equal(await archive.count(), 0);
      if (touch) await more.tap();
      else await more.click();
      await assertLockMenu(page, true);
      await mkdir(".artifacts/session-deletion-lock", { recursive: true });
      await page.screenshot({
        path: `.artifacts/session-deletion-lock/locked-menu-${width}.png`,
        animations: "disabled",
      });
      await menuItem(page, "置顶任务").click();
      await page.waitForFunction(() =>
        Boolean(
          globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === "local")
            ?.pinnedAt,
        ),
      );
      await openMenu(page, title, touch);
      await assertLockMenu(page, true, true);
      await menuItem(page, "解锁任务").click();
      await page.locator('[data-slot="context-menu-content"]').waitFor({ state: "detached" });
      if (touch) await row.getByText(title, { exact: true }).tap();
      else await row.hover();
      await archive.waitFor();
      await openMenu(page, title, touch);
      await assertLockMenu(page, false, true);
      await assertPermanentDeleteMenuDistinction(page);
      await menuItem(page, "彻底删除任务").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("彻底删除这个任务？", { exact: true }).waitFor();
      await assertPermanentDeleteDialogHierarchy(page, title);
      await dialog.getByRole("button", { name: /^取消/ }).click();
      await dialog.waitFor({ state: "detached" });
      assert.ok(await row.isVisible());

      const mutations = await page.evaluate(() =>
        globalThis.__sidebarOrganization.calls.filter((call) =>
          ["lock-task", "pin-task", "archive-task", "delete-task", "delete"].includes(call.method),
        ),
      );
      assert.deepEqual(
        mutations.map(({ method }) => method),
        ["lock-task", "pin-task", "lock-task"],
      );
      for (const { params } of mutations) {
        assert.equal(params.taskId, "local");
        assert.equal(params.workspacePath, "/fixture/repo");
        assert.equal(params.workspaceIdentity, undefined);
      }
      assert.deepEqual(
        mutations.filter(({ method }) => method === "lock-task").map(({ params }) => params.locked),
        [true, false],
      );
    },
  );
}

test(
  "task deletion lock failure and stale deletion confirmation preserve the conversation",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const title = "本地项目会话";
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?desktop=1`);
    await openMenu(page, title);
    await page.evaluate(() => {
      globalThis.__sidebarOrganization.menuControl.failMutation = "lock-task";
    });
    await menuItem(page, "上锁任务").click();
    await page.getByText("未能更新任务锁定状态，请刷新后重试。", { exact: true }).waitFor();
    await openMenu(page, title);
    await assertLockMenu(page, false);
    await menuItem(page, "彻底删除任务").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("彻底删除这个任务？", { exact: true }).waitFor();
    await page.evaluate(() => globalThis.__sidebarOrganization.menuControl.lockFromPeer("local"));
    await dialog.getByRole("button", { name: /^彻底删除/ }).click();
    await page
      .getByText("任务已上锁，解锁后才能删除。", { exact: true })
      .waitFor({ timeout: 5000 });
    await openMenu(page, title);
    await assertLockMenu(page, true);
    await page.close();
  },
);

for (const kind of ["ssh", "wsl"])
  test(
    `local file actions stay local beside a same-path ${kind} project`,
    { timeout: 120000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?desktop=1${kind === "wsl" ? "&wsl=1" : ""}`,
      );
      await openMenu(page, "本地项目会话");
      await menuItem(page, "更多操作").hover();
      const localAction = page.getByRole("menuitem", { name: /在.*中打开$/ });
      assert.notEqual(await localAction.getAttribute("aria-disabled"), "true");
      await localAction.click();
      const call = await page.evaluate(() =>
        globalThis.__sidebarOrganization.calls.find(
          (item) => item.method === "open-editor" || item.method === "open-native-folder",
        ),
      );
      assert.equal(call.params.path, "/fixture/repo");
      assert.equal(call.params.options?.remoteTarget, undefined);
      await openMenu(page, "远程项目会话");
      await menuItem(page, "更多操作").hover();
      const remoteAction = page.getByRole("menuitem", { name: /在.*中打开$/ });
      assert.equal((await remoteAction.getAttribute("aria-disabled")) === "true", kind === "ssh");
      await mkdir(".artifacts/sidebar-context-menu-review", { recursive: true });
      await page.screenshot({
        path: `.artifacts/sidebar-context-menu-review/remote-file-menu-${kind}.png`,
        animations: "disabled",
      });
      if (kind === "wsl") {
        await remoteAction.click();
        const opened = await page.evaluate(() =>
          globalThis.__sidebarOrganization.calls
            .filter((item) => item.method === "open-editor")
            .at(-1),
        );
        assert.equal(opened.params.path, "/fixture/repo");
        assert.equal(opened.params.options.pathKind, "directory");
        assert.equal(opened.params.options.remoteTarget.kind, "wsl");
        assert.equal(
          opened.params.options.workspaceIdentity,
          await page.evaluate(() => globalThis.__sidebarOrganization.identity),
        );
      }
    },
  );

for (const width of [1280, 390]) {
  test(
    `chat menu failures preserve facts and allow retry at ${width}px`,
    { timeout: 180000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const touch = width === 390;
      const page = await browser.newPage({
        viewport: { width, height: 1000 },
        isMobile: touch,
        hasTouch: touch,
      });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const url = `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`;
      for (const [initialTitle, taskId] of [
        ["本地项目会话", "local"],
        ["工作树子会话", "child"],
        ["置顶会话", "pinned"],
        ["远程项目会话", "remote"],
      ]) {
        await page.goto(url);
        let title = initialTitle;
        await page
          .locator("[data-task-item-key]")
          .filter({ has: page.getByText(title, { exact: true }) })
          .waitFor();
        const original = await page.evaluate(
          (id) => globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === id),
          taskId,
        );
        await page.evaluate(() => {
          globalThis.__sidebarOrganization.menuControl.failMutation = "pin-task";
        });
        await openMenu(page, title, touch);
        await menuItem(page, original.pinnedAt ? "取消置顶任务" : "置顶任务").click();
        await page.getByText("更新置顶状态失败", { exact: true }).waitFor();
        await openMenu(page, title, touch);
        await menuItem(page, original.pinnedAt ? "取消置顶任务" : "置顶任务").waitFor();
        await page.keyboard.press("Escape");
        assert.deepEqual(
          await page.evaluate(
            (id) => globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === id),
            taskId,
          ),
          original,
        );
        await page.evaluate(() => {
          globalThis.__sidebarOrganization.menuControl.failMutation = "rename-task";
        });
        await openMenu(page, title, touch);
        await menuItem(page, "重命名任务").click();
        const dialog = page.getByRole("dialog");
        const newTitle = `${initialTitle}（已重命名）`;
        await dialog.getByRole("textbox").fill(newTitle);
        await dialog.getByRole("button", { name: "确认", exact: true }).click();
        await page.getByText("重命名任务失败", { exact: true }).waitFor();
        assert.equal(await dialog.getByRole("textbox").inputValue(), newTitle);
        assert.deepEqual(errors, []);
        await page.evaluate(() => {
          globalThis.__sidebarOrganization.menuControl.failMutation = "";
        });
        await dialog.getByRole("button", { name: "确认", exact: true }).click();
        await dialog.waitFor({ state: "detached" });
        title = newTitle;
        await page
          .locator("[data-task-item-key]")
          .filter({ has: page.getByText(title, { exact: true }) })
          .waitFor();
        for (const [method, label, failure] of [
          ["unread-task", "标记为未读", "标记未读失败"],
          ["archive-task", "归档任务", "归档任务失败"],
        ]) {
          const previous = await page.evaluate(
            (id) => globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === id),
            taskId,
          );
          await page.evaluate((method) => {
            globalThis.__sidebarOrganization.menuControl.failMutation = method;
          }, method);
          await openMenu(page, title, touch);
          await menuItem(page, label).click();
          await page.getByText(failure, { exact: true }).waitFor();
          if (taskId === "child" && method === "unread-task") {
            await mkdir(".artifacts/sidebar-context-menu-review", { recursive: true });
            await page.screenshot({
              path: `.artifacts/sidebar-context-menu-review/failure-${width}.png`,
              animations: "disabled",
            });
          }
          const task = await page.evaluate(
            (id) => globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === id),
            taskId,
          );
          assert.deepEqual(task, previous, `${taskId}: rejected ${method} preserves facts`);
          assert.deepEqual(errors, []);
          await page.evaluate(() => {
            globalThis.__sidebarOrganization.menuControl.failMutation = "";
          });
          await openMenu(page, title, touch);
          await menuItem(page, label).click();
          await page.waitForFunction(
            ({ id, field }) =>
              Boolean(
                globalThis.__sidebarOrganization.tasks().find((task) => task.taskId === id)?.[
                  field
                ],
              ),
            { id: taskId, field: method === "unread-task" ? "unreadAt" : "archivedAt" },
          );
        }
        const routed = await page.evaluate(
          (id) =>
            globalThis.__sidebarOrganization.calls.filter((call) => call.params?.taskId === id),
          taskId,
        );
        for (const call of routed) {
          assert.equal(call.params.workspacePath, "/fixture/repo");
          assert.equal(
            call.params.workspaceIdentity,
            taskId === "remote"
              ? await page.evaluate(() => globalThis.__sidebarOrganization.identity)
              : undefined,
          );
        }
        await page.getByText("登录优化", { exact: true }).waitFor();
        await page
          .locator('[data-binding-id="tree-a"]')
          .getByRole("img", { name: "工作树可用", exact: true })
          .waitFor();
      }
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
}
