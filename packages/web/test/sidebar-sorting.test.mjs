import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const out = new URL("../../../.artifacts/sidebar-sorting/", import.meta.url);
const observations = [];
async function choose(page, kind, label) {
  for (const menu of await page.locator('[data-slot="context-menu-content"]').all())
    await menu.waitFor({ state: "hidden" });
  await page.getByTestId("sidebar-organize").hover();
  await page.getByRole("menuitem", { name: kind, exact: true }).hover();
  await page
    .getByRole(kind === "专注" ? "menuitemradio" : "menuitem", { name: label, exact: true })
    .click();
  await page.getByRole("menu", { name: kind, exact: true }).waitFor({ state: "hidden" });
  const value = {
    全部: ["focus", "all"],
    项目: ["focus", "projects"],
    工作树: ["focus", "worktrees"],
    会话: ["focus", "chats"],
    最近创建: ["sortBy", "created"],
    最近更新: ["sortBy", "updated"],
    按日期分段: ["organizeBy", "chronological"],
  }[label];
  if (value)
    await page.waitForFunction(
      ([key, expected]) =>
        JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences"))[key] === expected,
      value,
    );
}
const rows = (page) =>
  page
    .locator("[data-task-item-key]:visible")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-task-item-key").split(":").at(-1)),
    );
const trees = (page) =>
  page
    .locator("[data-binding-id]:visible")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-binding-id")));
const entries = (page, kind) =>
  page.locator("[data-sidebar-ref]:visible").evaluateAll(
    (nodes, kind) =>
      nodes
        .map((node) => JSON.parse(node.getAttribute("data-sidebar-ref")))
        .filter((ref) => ref.kind === kind)
        .map((ref) => ref.workspaceIdentity || ref.workspacePath || ref.bindingId),
    kind,
  );
async function record(page, name, data) {
  observations.push({ name, ...data });
  await page.screenshot({
    path: new URL(`${name}.png`, out).pathname.replace(/^\/(?=[A-Z]:)/, ""),
    animations: "disabled",
  });
}

test(
  "sidebar sorting respects manual placement, focus and source refresh",
  { timeout: 240000 },
  async (t) => {
    await mkdir(out, { recursive: true });
    const { browser, port } = await startWorkflowProgressBrowser(t);
    t.after(async () =>
      writeFile(new URL("observations.json", out), JSON.stringify(observations, null, 2)),
    );
    async function open(query = "", variedTimes = false) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(45000);
      if (variedTimes) query = "?sorting";
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html${query}`);
      await page.getByText("远程修复", { exact: true }).waitFor();
      t.after(() => page.close());
      return page;
    }

    await t.test("focus menu order and selected scope survive reload", async () => {
      const page = await open();
      await page.getByTestId("sidebar-organize").hover();
      await page.getByRole("menuitem", { name: "专注", exact: true }).hover();
      assert.deepEqual(await page.getByRole("menuitemradio").allTextContents(), [
        "全部",
        "项目",
        "工作树",
        "会话",
      ]);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      for (const label of ["项目", "工作树", "会话", "全部"]) {
        await choose(page, "专注", label);
        const before = await page.evaluate(() =>
          JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")),
        );
        await page.reload();
        await page.waitForFunction(
          (expected) =>
            JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")).focus === expected,
          before.focus,
        );
        await page.getByTestId("unified-sidebar-tree").waitFor();
        await record(page, `scope-${before.focus}`, { preferences: before });
      }
    });

    await t.test(
      "time sorting works in project children, tree children and flat chats",
      async () => {
        const page = await open("", true);
        await choose(page, "筛选和排序", "最近创建");
        await page.getByText("本地项目会话", { exact: true }).waitFor();
        await page.getByText("工作树主会话", { exact: true }).waitFor();
        const created = await rows(page);
        await record(page, "created-debug", {
          created,
          tasks: await page.evaluate(() =>
            globalThis.__sidebarOrganization
              .tasks()
              .map(({ taskId, createdAt, updatedAt }) => ({ taskId, createdAt, updatedAt })),
          ),
        });
        assert.ok(created.indexOf("local") < created.indexOf("second"));
        assert.ok(created.indexOf("root-a") < created.indexOf("child"));
        await choose(page, "筛选和排序", "最近更新");
        const updated = await rows(page);
        assert.ok(updated.indexOf("second") < updated.indexOf("local"));
        assert.ok(updated.indexOf("child") < updated.indexOf("root-a"));
        await choose(page, "专注", "会话");
        const flatUpdated = await rows(page);
        assert.deepEqual(
          flatUpdated.filter((id) => id !== "pinned"),
          ["independent", "remote-tree", "remote", "child", "root-a", "second", "local"],
        );
        await choose(page, "筛选和排序", "最近创建");
        const flatCreated = await rows(page);
        assert.deepEqual(
          flatCreated.filter((id) => id !== "pinned"),
          ["local", "second", "root-a", "child", "remote", "remote-tree", "independent"],
        );
        await choose(page, "筛选和排序", "按日期分段");
        assert.deepEqual(await rows(page), flatCreated);
        await page.reload();
        await page.getByText("本地项目会话", { exact: true }).waitFor();
        assert.deepEqual(await rows(page), flatCreated);
        await record(page, "time-sort", { created, updated, flatUpdated, flatCreated });
      },
    );

    await t.test(
      "manual project and tree root order survives focus changes and reload",
      async () => {
        const page = await open();
        await choose(page, "专注", "项目");
        await page
          .getByText("远程服务", { exact: true })
          .dragTo(page.getByText("网站项目", { exact: true }));
        await page.waitForFunction(
          () =>
            globalThis.__sidebarOrganization
              .snapshot()
              .rootOrders.filter((ref) => ref.kind === "project")[0]?.workspaceIdentity,
        );
        const projectOrder = await entries(page, "project");
        await choose(page, "专注", "全部");
        assert.deepEqual(await entries(page, "project"), projectOrder);
        await choose(page, "专注", "工作树");
        await page
          .locator('[data-binding-id="remote-tree"]')
          .dragTo(page.locator('[data-binding-id="tree-a"]'));
        await page.waitForFunction(
          () =>
            globalThis.__sidebarOrganization
              .snapshot()
              .rootOrders.filter((ref) => ref.kind === "worktree")[0]?.bindingId === "remote-tree",
        );
        const treeOrder = await trees(page);
        await page.reload();
        await page.getByText("远程修复", { exact: true }).waitFor();
        assert.deepEqual(await trees(page), treeOrder);
        await choose(page, "专注", "全部");
        assert.deepEqual(await entries(page, "project"), projectOrder);
        assert.deepEqual(await trees(page), treeOrder);
        await record(page, "manual-root-order", { projectOrder, treeOrder });
      },
    );

    await t.test("partial source refresh must preserve unranked worktree order", async () => {
      const page = await open();
      await choose(page, "专注", "工作树");
      await page.evaluate(() =>
        globalThis.__sidebarOrganization.setReadError(false, "audit-read-error"),
      );
      const row = page.locator('[data-binding-id="tree-a"]');
      await row.getByTestId("sidebar-source-error").waitFor();
      const before = await trees(page);
      await row.getByTestId("sidebar-source-error").click();
      await page.evaluate(() => globalThis.__sidebarOrganization.setReadError(false, null, false));
      await page.getByRole("button", { name: "重新读取", exact: true }).click();
      await row.getByTestId("sidebar-source-error").waitFor({ state: "detached" });
      const after = await trees(page);
      await record(page, "source-refresh-order", { before, after });
      assert.deepEqual(after, before, "rereading one source must not reorder unchanged trees");
    });

    await t.test("direct section chats accept drag reorder", async () => {
      const page = await open();
      await page.evaluate(() => {
        const api = globalThis.__sidebarOrganization;
        const snapshot = api.snapshot();
        snapshot.sections = [
          {
            id: "direct",
            title: "手动会话排序",
            entries: ["local", "second"].map((taskId) => ({
              kind: "task",
              workspace: { workspacePath: api.origin },
              taskId,
            })),
          },
        ];
        localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
      });
      await page.reload();
      await page.getByText("手动会话排序", { exact: true }).waitFor();
      const before = await page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
      await page
        .getByText("第二个项目会话", { exact: true })
        .dragTo(page.getByText("本地项目会话", { exact: true }));
      await page.waitForFunction(
        () =>
          globalThis.__sidebarOrganization.snapshot().sections[0]?.entries[0]?.taskId === "second",
      );
      const after = await page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
      const mutations = await page.evaluate(() =>
        globalThis.__sidebarOrganization.calls.filter((call) => call.method === "organize"),
      );
      await record(page, "direct-chat-drag", { before, after, mutations });
      assert.deepEqual(
        after.sections[0].entries.map((ref) => ref.taskId),
        ["second", "local"],
        "chat rows must receive reorder drops",
      );
      await page.getByTestId("sidebar-organize").hover();
      await page.getByRole("menuitem", { name: "撤销整理", exact: true }).click();
      await page.waitForFunction(
        () =>
          globalThis.__sidebarOrganization.snapshot().sections[0]?.entries[0]?.taskId === "local",
      );
      await choose(page, "专注", "会话");
      await page
        .getByText("第二个项目会话", { exact: true })
        .dragTo(page.getByText("本地项目会话", { exact: true }));
      await page.waitForFunction(
        () =>
          globalThis.__sidebarOrganization.snapshot().sections[0]?.entries[0]?.taskId === "second",
      );
      await page.reload();
      await page.getByText("第二个项目会话", { exact: true }).waitFor();
      assert.deepEqual(
        (await rows(page)).filter((id) => ["local", "second"].includes(id)),
        ["second", "local"],
      );
    });

    await t.test(
      "focused section up action must move relative to visible neighboring sections",
      async () => {
        const page = await open();
        await page.evaluate(() => {
          const api = globalThis.__sidebarOrganization;
          const snapshot = api.snapshot();
          snapshot.sections = [
            {
              id: "a",
              title: "项目甲",
              entries: [{ kind: "project", workspacePath: api.origin, localProjectId: "project" }],
            },
            {
              id: "hidden",
              title: "隐藏工作树分区",
              entries: [
                { kind: "worktree", origin: { workspacePath: api.origin }, bindingId: "tree-a" },
              ],
            },
            {
              id: "b",
              title: "项目乙",
              entries: [
                { kind: "project", workspacePath: api.origin, workspaceIdentity: api.identity },
              ],
            },
          ];
          localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
        });
        await page.reload();
        await choose(page, "专注", "项目");
        const before = await page
          .locator("[data-sidebar-section]:visible")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-sidebar-section")));
        await page.getByRole("button", { name: "项目乙", exact: true }).click({ button: "right" });
        await page.getByRole("menuitem", { name: "上移", exact: true }).click();
        await page.waitForFunction(
          () => globalThis.__sidebarOrganization.snapshot().sections[0]?.id === "b",
        );
        const after = await page
          .locator("[data-sidebar-section]:visible")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-sidebar-section")));
        const stored = await page.evaluate(() =>
          globalThis.__sidebarOrganization.snapshot().sections.map((section) => section.id),
        );
        await record(page, "focused-section-up", { before, after, stored });
        assert.deepEqual(
          after,
          ["b", "a"],
          "moving up in focused view must visibly change section position",
        );
        assert.deepEqual(stored, ["b", "a", "hidden"]);
        await page.locator('[data-slot="context-menu-content"]').waitFor({ state: "detached" });
        await page.getByRole("button", { name: "项目乙", exact: true }).click({ button: "right" });
        assert.equal(
          await page
            .getByRole("menuitem", { name: "上移", exact: true })
            .getAttribute("aria-disabled"),
          "true",
        );
        await page.getByRole("menuitem", { name: "下移", exact: true }).click();
        await page.waitForFunction(
          () => globalThis.__sidebarOrganization.snapshot().sections[1]?.id === "b",
        );
        await choose(page, "专注", "全部");
        await page.getByText("隐藏工作树分区", { exact: true }).waitFor();
      },
    );

    await t.test("inherited chats in a mixed section are globally time sorted", async () => {
      const page = await open("", true);
      await page.evaluate(() => {
        const api = globalThis.__sidebarOrganization;
        const snapshot = api.snapshot();
        snapshot.sections = [
          {
            id: "mixed",
            title: "多来源会话",
            entries: [
              { kind: "project", workspacePath: api.origin, localProjectId: "project" },
              { kind: "worktree", origin: { workspacePath: api.origin }, bindingId: "tree-a" },
            ],
          },
        ];
        localStorage.setItem("sidebar-fixture-organization", JSON.stringify(snapshot));
      });
      await page.reload();
      await choose(page, "专注", "会话");
      await choose(page, "筛选和排序", "最近更新");
      const updated = (await rows(page)).filter((id) =>
        ["local", "second", "root-a", "child"].includes(id),
      );
      await record(page, "inherited-chat-order", {
        updated,
        expected: ["child", "root-a", "second", "local"],
      });
      assert.deepEqual(updated, ["child", "root-a", "second", "local"]);
      const before = await page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
      await choose(page, "筛选和排序", "最近创建");
      assert.deepEqual(
        (await rows(page)).filter((id) => ["local", "second", "root-a", "child"].includes(id)),
        ["local", "second", "root-a", "child"],
      );
      await choose(page, "筛选和排序", "按日期分段");
      assert.deepEqual(
        (await rows(page)).filter((id) => ["local", "second", "root-a", "child"].includes(id)),
        ["local", "second", "root-a", "child"],
      );
      assert.deepEqual(
        await page.evaluate(() => globalThis.__sidebarOrganization.snapshot()),
        before,
      );
    });
  },
);
