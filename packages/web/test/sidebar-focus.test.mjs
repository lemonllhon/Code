import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "scoped error presents technical details with a separate recovery action",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 320, height: 400 }, locale: "en-US" });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-animation.html?error`, {
      waitUntil: "commit",
    });
    const notice = page.getByRole("alert").filter({ hasText: "Temporary panel error" });
    await notice.waitFor({ timeout: 45_000 });
    const details = notice.getByRole("button", { name: "View component stack" });
    assert.equal(await details.getAttribute("aria-expanded"), "false");
    await details.press("Enter");
    await notice.locator("pre").filter({ hasText: "BrokenPanel" }).waitFor();
    await notice.getByRole("button", { name: "Try this section again" }).click();
    await page.getByText("Panel recovered", { exact: true }).waitFor();
  },
);

async function focus(page, label, touch = false) {
  for (const menu of await page.locator('[data-slot="context-menu-content"]').all())
    await menu.waitFor({ state: "hidden" });
  const trigger = page.getByTestId("sidebar-organize");
  if (touch) await trigger.tap();
  else await trigger.hover();
  const entry = page.getByRole("menuitem", { name: "显示内容", exact: true });
  if (touch) await entry.tap();
  else await entry.hover();
  const option = page.getByRole("menuitemradio", { name: label, exact: true });
  await option.waitFor();
  if (touch) await option.tap();
  else await option.click();
  await page.getByRole("menu", { name: "显示内容", exact: true }).waitFor({ state: "hidden" });
  await page.waitForFunction(
    (expected) =>
      JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences") || "{}").focus === expected,
    { 全部: "all", 项目: "projects", 工作树: "worktrees", 会话: "chats" }[label],
  );
}

test(
  "sidebar focus filters content without changing organization or source routing",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
    await page.getByText("远程修复", { exact: true }).waitFor();
    assert.equal(await page.getByTestId("sidebar-organize").innerText(), "侧边栏");
    const before = await page.evaluate(() => ({
      snapshot: globalThis.__sidebarOrganization.snapshot(),
      facts: globalThis.__sidebarOrganization.facts,
    }));
    await focus(page, "项目");
    await page.getByText("远程服务", { exact: true }).waitFor();
    assert.equal(await page.getByText("登录优化", { exact: true }).count(), 0);
    const project = page.getByRole("button", { name: "网站项目", exact: true });
    const projectChat = page.getByText("本地项目会话", { exact: true });
    await projectChat.waitFor();
    await project.click();
    await projectChat.waitFor({ state: "hidden" });
    await project.click();
    await projectChat.waitFor();
    assert.equal(await page.getByText("独立讨论", { exact: true }).count(), 0);
    await focus(page, "工作树");
    await page.getByText("登录优化", { exact: true }).waitFor();
    await page.getByText("远程修复", { exact: true }).waitFor();
    assert.equal(await page.getByText("网站项目", { exact: true }).count(), 0);
    await page.getByText("工作树子会话", { exact: true }).waitFor();
    assert.equal(await page.getByText("本地项目会话", { exact: true }).count(), 0);
    await focus(page, "会话");
    for (const title of [
      "本地项目会话",
      "工作树主会话",
      "工作树子会话",
      "远程项目会话",
      "远程工作树会话",
      "独立讨论",
      "置顶会话",
    ]) {
      await page.getByText(title, { exact: true }).waitFor();
      assert.equal(await page.getByText(title, { exact: true }).count(), 1);
    }
    assert.equal(await page.locator("[data-sidebar-entry]:visible").count(), 0);
    const remoteChat = page
      .locator("[data-task-item-key]")
      .filter({ has: page.getByText("远程项目会话", { exact: true }) });
    await remoteChat.getByText(/远程服务 · 远程项目/).waitFor();
    await page.getByText("远程项目会话", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "单独移入分区…", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByText("远程项目会话", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "标记为未读", exact: true }).click();
    const routed = await page.evaluate(() =>
      globalThis.__sidebarOrganization.calls.find((call) => call.method === "unread-task"),
    );
    assert.equal(
      routed.params.workspaceIdentity,
      await page.evaluate(() => globalThis.__sidebarOrganization.identity),
    );
    await page.getByTestId("sidebar-archive-toggle").click();
    await page.getByText("已归档会话", { exact: true }).waitFor();
    await page.getByRole("button", { name: "返回工作空间", exact: true }).click();
    await page.getByText("工作树子会话", { exact: true }).waitFor();
    assert.equal(await page.getByText("网站项目", { exact: true }).count(), 0);
    const after = await page.evaluate(() => ({
      snapshot: globalThis.__sidebarOrganization.snapshot(),
      facts: globalThis.__sidebarOrganization.facts,
    }));
    assert.deepEqual(after.snapshot, before.snapshot);
    assert.equal(after.facts.connects, before.facts.connects);
    assert.equal(after.facts.drafts, before.facts.drafts);
    assert.equal(after.facts.selected, before.facts.selected);
    await page.reload();
    await page.getByText("工作树子会话", { exact: true }).waitFor();
    assert.equal(await page.getByText("网站项目", { exact: true }).count(), 0);
    await mkdir(".artifacts/sidebar-organization", { recursive: true });
    await page.screenshot({
      path: ".artifacts/sidebar-organization/focus-chats.png",
      animations: "disabled",
    });
    await focus(page, "全部");
    await page.getByText("网站项目", { exact: true }).waitFor();
    await page.getByText("登录优化", { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  },
);

test(
  "empty categories disappear and touch focus can return to all",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?empty=1&theme=sepia-light`,
    );
    await page.getByText("网站项目", { exact: true }).waitFor();
    await page.waitForFunction(() => Boolean(globalThis.__sidebarOrganization));
    assert.equal(await page.getByTestId("sidebar-worktrees-section").count(), 0);
    assert.equal(await page.getByRole("button", { name: "置顶", exact: true }).count(), 0);
    await focus(page, "工作树", true);
    await page.getByRole("status").filter({ hasText: "暂无内容" }).waitFor();
    const showAll = page.getByRole("button", { name: "显示全部", exact: true });
    assert.equal(await showAll.isVisible(), true);
    await showAll.tap();
    await page.getByText("网站项目", { exact: true }).waitFor();
    await focus(page, "项目", true);
    await page.reload();
    await page.getByText("网站项目", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-task-item-key]:visible").count(), 0);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.close();
  },
);

test(
  "mixed sections retain placement and full context menus in focused projections",
  { timeout: 180000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
    await page.getByText("远程修复", { exact: true }).waitFor();
    await page.evaluate(() => {
      const api = globalThis.__sidebarOrganization;
      const snapshot = api.snapshot();
      snapshot.sections = [
        {
          id: "mixed",
          title: "混合分区",
          entries: [
            { kind: "project", workspacePath: api.origin, localProjectId: "project" },
            { kind: "worktree", origin: { workspacePath: api.origin }, bindingId: "tree-a" },
          ],
        },
        {
          id: "separate",
          title: "单独放置",
          entries: [
            { kind: "task", workspace: { workspacePath: api.origin }, taskId: "local" },
            {
              kind: "worktree",
              origin: { workspacePath: api.origin, workspaceIdentity: api.identity },
              bindingId: "remote-tree",
            },
          ],
        },
        { id: "empty", title: "空分区", entries: [] },
      ];
      localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
    });
    await page.reload();
    await page.getByText("空分区", { exact: true }).waitFor();
    await focus(page, "项目");
    await page.getByText("网站项目", { exact: true }).waitFor();
    await page.getByRole("button", { name: "单独放置", exact: true }).waitFor();
    await page.getByRole("button", { name: "空分区", exact: true }).waitFor();
    await page.getByText("当前筛选无匹配内容", { exact: true }).waitFor();
    await page.getByText("第二个项目会话", { exact: true }).waitFor();
    assert.equal(await page.getByText("本地项目会话", { exact: true }).count(), 0);
    await page.getByText("混合分区", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "拆分分区…", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await focus(page, "会话");
    for (const title of [
      "本地项目会话",
      "第二个项目会话",
      "工作树主会话",
      "工作树子会话",
      "远程工作树会话",
    ])
      assert.equal(await page.getByText(title, { exact: true }).count(), 1);
    await page.getByText("本地项目会话", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "移出当前分区", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    const before = await page.evaluate(() =>
      localStorage.getItem("lcode-sidebar-tree-expansion-v1"),
    );
    await focus(page, "工作树");
    await page.getByText("登录优化", { exact: true }).waitFor();
    await page.getByText("远程修复", { exact: true }).waitFor();
    await page.getByText("工作树子会话", { exact: true }).waitFor();
    assert.equal(await page.getByText("第二个项目会话", { exact: true }).count(), 0);
    await focus(page, "全部");
    await page.getByText("空分区", { exact: true }).waitFor();
    await page.getByText("工作树子会话", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => localStorage.getItem("lcode-sidebar-tree-expansion-v1")),
      before,
    );
    await page.close();
  },
);

test(
  "filtered touch sidebar creates mixed and empty sections without carrying hidden batch selections",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(10000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html`);
    await page.getByText("本地项目会话", { exact: true }).waitFor();

    const organize = async (name) => {
      await page.getByTestId("sidebar-organize").tap();
      await page.getByRole("menuitem", { name, exact: true }).tap();
    };
    await organize("批量整理");
    await page.getByRole("checkbox", { name: "已选择 网站项目", exact: true }).tap();
    await page.getByRole("checkbox", { name: "已选择 登录优化", exact: true }).tap();
    await focus(page, "项目", true);
    await page.getByText("已选择 1", { exact: true }).waitFor();
    await page.getByRole("button", { name: "取消", exact: true }).tap();
    const create = async (title) => {
      await organize("新建分区");
      const dialog = page.getByTestId("sidebar-organization-dialog");
      await dialog.getByLabel("分区名称", { exact: true }).fill(title);
      return dialog;
    };
    let dialog = await create("客户 A");
    const search = dialog.getByRole("textbox", { name: "搜索名称或来源…" });
    for (const title of ["网站项目", "登录优化", "独立讨论"]) {
      await search.fill(title);
      await dialog.getByRole("checkbox", { name: new RegExp(`^${title} `) }).tap();
    }
    await dialog
      .getByTestId("sidebar-member-selection")
      .getByText("网站项目", { exact: true })
      .waitFor();
    await page.evaluate(() => globalThis.__sidebarOrganization.externalSection());
    const confirm = dialog.getByRole("button", { name: "确定", exact: true });
    const review = dialog.getByRole("button", { name: "确认最新位置", exact: true });
    await review.waitFor();
    assert.equal(await confirm.isDisabled(), true);
    assert.equal(await dialog.getByLabel("分区名称", { exact: true }).inputValue(), "客户 A");
    await review.tap();
    await confirm.tap();
    await page.getByRole("button", { name: "客户 A", exact: true }).waitFor();
    const kinds = await page.evaluate(() =>
      globalThis.__sidebarOrganization
        .snapshot()
        .sections.find((section) => section.title === "客户 A")
        .entries.map((entry) => entry.kind),
    );
    assert.deepEqual(kinds, ["project", "worktree", "task"]);
    assert.equal(await page.getByText("独立讨论", { exact: true }).count(), 0);

    dialog = await create("客户 B");
    await dialog.getByRole("button", { name: "确定", exact: true }).tap();
    await page.getByRole("button", { name: "客户 B", exact: true }).waitFor();
    await focus(page, "工作树", true);
    await page.getByRole("button", { name: "客户 B", exact: true }).waitFor();
    const treeRow = page.getByRole("button", { name: "登录优化", exact: true });
    const treeChat = page.getByText("工作树子会话", { exact: true });
    await treeChat.waitFor();
    await treeRow.tap();
    await treeChat.waitFor({ state: "hidden" });
    await focus(page, "项目", true);
    await organize("展开所有活动区块");
    await focus(page, "工作树", true);
    assert.equal(await treeRow.getAttribute("aria-expanded"), "false");
    await treeRow.tap();
    await treeChat.waitFor();
    await focus(page, "会话", true);
    await page.getByText("独立讨论", { exact: true }).waitFor();
    assert.equal(await page.getByText("独立讨论", { exact: true }).count(), 1);

    await page.getByRole("button", { name: "客户 A · 更多操作", exact: true }).tap();
    await page.getByRole("menuitem", { name: "在此新建会话…", exact: true }).tap();
    await dialog.getByRole("checkbox", { name: /^网站项目 / }).tap();
    assert.equal(await confirm.isEnabled(), true);
    await page.evaluate(() => {
      const api = globalThis.__sidebarOrganization;
      const section = api.snapshot().sections.find((item) => item.title === "客户 A");
      api.moveExternally(
        section.entries.find((entry) => entry.kind === "project"),
        null,
      );
    });
    await dialog.getByText("所选目标已不可用，请重新选择。", { exact: true }).waitFor();
    assert.equal(await confirm.isDisabled(), true);
    await dialog.getByRole("checkbox", { name: /^登录优化 / }).tap();
    await confirm.tap();
    await dialog.waitFor({ state: "detached" });
    const creates = await page.evaluate(() => globalThis.__sidebarOrganization.facts.creates);
    assert.equal(creates.length, 1);
    assert.equal(creates[0].worktree.bindingId, "tree-a");
    await page.close();
  },
);
