import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const menu = (page, name) => page.getByRole("menuitem", { name, exact: true });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const snapshot = (page) => page.evaluate(() => globalThis.__sidebarOrganization.snapshot());
const organize = (page) => page.getByTestId("sidebar-organize").hover();
const dialog = (page) => page.getByTestId("sidebar-organization-dialog");

async function simulateLostReplies(page) {
  await page.evaluate(() =>
    globalThis.__sidebarOrganization.loseNextOrganizationReplies({
      receipt: true,
      emitChange: false,
    }),
  );
}

async function waitForConfirmationNotice(page) {
  await page.getByText("整理结果待确认。请在整理菜单中确认上次提交。", { exact: true }).waitFor();
  assert.equal(await page.getByText("整理失败，原有内容已保留。", { exact: true }).count(), 0);
}

async function confirmPreviousSubmission(page) {
  await page.evaluate(() => globalThis.__sidebarOrganization.restoreOrganizationReplies());
  await organize(page);
  await menu(page, "确认上次提交").click();
  await button(dialog(page), "确认上次提交").click();
  await dialog(page).waitFor({ state: "detached" });
}

async function assertExactReplay(page, mutationType) {
  const writes = await page.evaluate(
    (type) =>
      globalThis.__sidebarOrganization.calls
        .filter(({ method, params }) => method === "organize" && params.mutations[0]?.type === type)
        .map(({ params }) => params),
    mutationType,
  );
  assert.equal(writes.length, 3);
  assert.deepEqual(writes, [writes[0], writes[0], writes[0]]);
}

test("sidebar direct organization actions", { timeout: 150000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const openPage = async (subtest, query = "") => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
    subtest.after(() => page.close());
    page.setDefaultNavigationTimeout(45000);
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html${query}`);
    await button(page, "网站项目").waitFor({ timeout: 30000 });
    return page;
  };

  await t.test("a same-position root drop preserves another kind's undo", async (subtest) => {
    const page = await openPage(subtest, "?sorting");
    const moveProject = () =>
      button(page, "远程服务").dragTo(button(page, "网站项目"), {
        targetPosition: { x: 10, y: 3 },
      });
    await moveProject();
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization.snapshot().rootOrders.some(({ kind }) => kind === "project"),
    );
    const projectsOnly = await snapshot(page);
    await page
      .locator('[data-binding-id="remote-tree"]')
      .dragTo(page.locator('[data-binding-id="tree-a"]'), { targetPosition: { x: 10, y: 3 } });
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization
        .snapshot()
        .rootOrders.some(({ kind }) => kind === "worktree"),
    );
    const beforeRepeat = await snapshot(page);
    assert.equal(beforeRepeat.revision, projectsOnly.revision + 1);
    await moveProject();
    assert.deepEqual(await snapshot(page), beforeRepeat);
    await organize(page);
    await menu(page, "撤销整理").click();
    await page.waitForFunction(
      (revision) => globalThis.__sidebarOrganization.snapshot().revision === revision,
      beforeRepeat.revision + 1,
    );
    assert.deepEqual((await snapshot(page)).rootOrders, projectsOnly.rootOrders);
  });

  await t.test("a drop at the existing default order keeps the prior undo", async (subtest) => {
    const page = await openPage(subtest, "?sorting");
    await organize(page);
    await menu(page, "新建分区").click();
    await dialog(page).getByLabel("分区名称", { exact: true }).fill("保留默认顺序");
    await button(dialog(page), "确定").click();
    await dialog(page).waitFor({ state: "detached" });
    const before = await snapshot(page);
    assert.deepEqual(before.rootOrders, []);
    await button(page, "网站项目").dragTo(button(page, "远程服务"), {
      targetPosition: { x: 10, y: 3 },
    });
    assert.deepEqual(await snapshot(page), before);
    await organize(page);
    await menu(page, "撤销整理").click();
    await page.waitForFunction(
      () => globalThis.__sidebarOrganization.snapshot().sections.length === 0,
    );
  });

  await t.test("dropping a root project on itself leaves the order unchanged", async (subtest) => {
    const page = await openPage(subtest, "?sorting");
    const remote = button(page, "远程服务");
    await remote.dragTo(button(page, "网站项目"), { targetPosition: { x: 10, y: 3 } });
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization.snapshot().rootOrders.some(({ kind }) => kind === "project"),
    );
    const before = await snapshot(page);
    await remote.dragTo(remote, {
      sourcePosition: { x: 70, y: 10 },
      targetPosition: { x: 10, y: 3 },
    });
    assert.deepEqual(await snapshot(page), before);
    await organize(page);
    await menu(page, "撤销整理").click();
    await page.waitForFunction(() =>
      globalThis.__sidebarOrganization
        .snapshot()
        .rootOrders.every(({ kind }) => kind !== "project"),
    );
  });

  await t.test("a project row cannot pull a worktree out of its section", async (subtest) => {
    const page = await openPage(subtest);
    await organize(page);
    await menu(page, "新建分区").click();
    await dialog(page).getByLabel("分区名称", { exact: true }).fill("工作树保留分区");
    await button(dialog(page), "确定").click();
    await dialog(page).waitFor({ state: "detached" });
    const sectionId = (await snapshot(page)).sections[0].id;
    const tree = page.locator('[data-binding-id="tree-a"]');
    await tree.dragTo(page.locator(`[data-sidebar-section=${JSON.stringify(sectionId)}]`));
    await page.waitForFunction(
      () => globalThis.__sidebarOrganization.snapshot().sections[0].entries.length === 1,
    );
    const before = await snapshot(page);
    await tree.dragTo(button(page, "网站项目"), { targetPosition: { x: 10, y: 3 } });
    assert.deepEqual(await snapshot(page), before);
  });

  await t.test(
    "a direct drop with missing replies can be confirmed and undone",
    async (subtest) => {
      const page = await openPage(subtest);
      await organize(page);
      await menu(page, "新建分区").click();
      await dialog(page).getByLabel("分区名称", { exact: true }).fill("直接拖放验证");
      await button(dialog(page), "确定").click();
      await dialog(page).waitFor({ state: "detached" });
      const before = await snapshot(page);
      const sectionId = before.sections[0].id;
      await simulateLostReplies(page);
      await page
        .locator('[data-binding-id="tree-a"]')
        .dragTo(page.locator(`[data-sidebar-section=${JSON.stringify(sectionId)}]`));
      await waitForConfirmationNotice(page);
      const moved = await snapshot(page);
      assert.equal(moved.revision, before.revision + 1);
      assert.equal(moved.sections[0].entries[0].bindingId, "tree-a");
      await confirmPreviousSubmission(page);
      await assertExactReplay(page, "move");
      assert.deepEqual(await snapshot(page), moved);
      await organize(page);
      await menu(page, "撤销整理").click();
      await page.waitForFunction(
        (revision) => globalThis.__sidebarOrganization.snapshot().revision === revision,
        moved.revision + 1,
      );
      assert.deepEqual((await snapshot(page)).sections, before.sections);
    },
  );

  await t.test(
    "confirming time sorting applies the originally selected preference",
    async (subtest) => {
      const page = await openPage(subtest, "?sorting&child-sorting");
      const row = (id) => page.locator(`[data-task-item-key$=":${id}"]`);
      const waitOrder = (ids) =>
        page.waitForFunction((expected) => {
          const order = [...document.querySelectorAll("[data-task-item-key]")]
            .filter((node) => node.getClientRects().length)
            .map((node) => node.getAttribute("data-task-item-key").split(":").at(-1))
            .filter((id) => expected.includes(id));
          return JSON.stringify(order) === JSON.stringify(expected);
        }, ids);
      const sortPreference = () =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem("lcode-sidebar-task-preferences")).sortBy,
        );

      await waitOrder(["second", "local"]);
      await row("local").dragTo(row("second"), { targetPosition: { x: 25, y: 3 } });
      await waitOrder(["local", "second"]);
      const manual = await snapshot(page);
      assert.ok(manual.rootOrders.some(({ kind }) => kind === "task"));
      assert.equal(await sortPreference(), "updated");

      await simulateLostReplies(page);
      await organize(page);
      await menu(page, "排序与布局").hover();
      await menu(page, "最近创建").click();
      await waitForConfirmationNotice(page);
      assert.equal(await sortPreference(), "updated");
      const cleared = await snapshot(page);
      assert.equal(cleared.revision, manual.revision + 1);
      assert.ok(cleared.rootOrders.every(({ kind }) => kind !== "task"));

      await confirmPreviousSubmission(page);
      await waitOrder(["local", "second"]);
      assert.equal(await sortPreference(), "created");
      assert.deepEqual(await snapshot(page), cleared);
      const resetWrites = await page.evaluate(() =>
        globalThis.__sidebarOrganization.calls
          .filter(
            ({ method, params }) =>
              method === "organize" &&
              params.mutations.some(
                ({ type, kind, entries }) =>
                  type === "reorderRoot" && kind === "task" && entries.length === 0,
              ),
          )
          .map(({ params }) => params),
      );
      assert.equal(resetWrites.length, 3);
      assert.deepEqual(resetWrites, [resetWrites[0], resetWrites[0], resetWrites[0]]);
    },
  );
});
