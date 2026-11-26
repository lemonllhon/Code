import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "touch can reorder direct chats through the existing section editor and restore focus",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sorting&theme=zai-light`,
    );
    await page.getByText("远程修复", { exact: true }).waitFor();
    await page.evaluate(() => {
      const api = globalThis.__sidebarOrganization;
      const snapshot = api.snapshot();
      snapshot.sections = [
        {
          id: "mobile",
          title: "触控排序",
          entries: [
            { kind: "task", workspace: { workspacePath: api.origin }, taskId: "local" },
            { kind: "worktree", origin: { workspacePath: api.origin }, bindingId: "tree-a" },
            { kind: "task", workspace: { workspacePath: api.origin }, taskId: "second" },
          ],
        },
      ];
      localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
    });
    await page.reload();
    const choose = async (kind, label) => {
      await page.getByTestId("sidebar-organize").tap();
      await page.getByRole("menuitem", { name: kind, exact: true }).tap();
      await page
        .getByRole(kind === "显示内容" ? "menuitemradio" : "menuitem", { name: label, exact: true })
        .tap();
      await page.getByRole("menu", { name: kind, exact: true }).waitFor({ state: "hidden" });
    };
    await choose("显示内容", "会话");
    await page.getByRole("button", { name: "触控排序 · 更多操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "编辑分区…", exact: true }).tap();
    const editor = page.getByTestId("sidebar-section-editor");
    await editor.getByRole("button", { name: "第二个项目会话 · 上移", exact: true }).tap();
    await editor.getByRole("button", { name: "第二个项目会话 · 上移", exact: true }).tap();
    await editor.getByRole("button", { name: "保存", exact: true }).tap();
    await editor.waitFor({ state: "detached" });
    const order = await page.evaluate(() =>
      globalThis.__sidebarOrganization
        .snapshot()
        .sections[0].entries.map((ref) => ref.taskId || ref.bindingId),
    );
    assert.deepEqual(
      order,
      ["second", "local", "tree-a"],
      "hidden container must remain in full saved membership",
    );
    await choose("排序与布局", "最近创建");
    await choose("排序与布局", "按日期分段");
    const before = await page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
    await page.reload();
    await page.getByText("第二个项目会话", { exact: true }).waitFor();
    assert.deepEqual(
      await page.evaluate(() => globalThis.__sidebarOrganization.snapshot()),
      before,
    );
    assert.equal(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")).focus,
      ),
      "chats",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    const visible = await page
      .locator("[data-task-item-key]:visible")
      .evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-task-item-key").split(":").at(-1)),
      );
    assert.ok(visible.indexOf("second") < visible.indexOf("local"));
    await page.getByTestId("sidebar-archive-toggle").tap();
    await page.getByText("已归档会话", { exact: true }).waitFor();
    await page.getByRole("button", { name: "返回工作空间", exact: true }).tap();
    await page.getByText("第二个项目会话", { exact: true }).waitFor();
    await mkdir(".artifacts/sidebar-sorting", { recursive: true });
    await page.screenshot({
      path: ".artifacts/sidebar-sorting/touch-order.png",
      animations: "disabled",
    });
    assert.deepEqual(errors, []);
  },
);
