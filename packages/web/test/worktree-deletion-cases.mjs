import assert from "node:assert/strict";

export async function runWorktreeDeletionCases({
  t,
  page,
  load,
  configure,
  calls,
  openProjectWorktrees,
}) {
  await t.test("切换分支后删除仍确认原任务分支，说明保留范围和阻止原因", async () => {
    for (const width of [1280, 390]) {
      const english = width === 390;
      await page.setViewportSize({ width, height: 900 });
      await load(`?switchedCheckout${english ? "&english" : ""}`);
      await page.evaluate(() => globalThis.__worktreeFixture.openSettings("delete"));
      const dialog = page.getByTestId("worktree-discard-dialog");
      const description = await dialog.innerText();
      assert.match(description, english ? /keep the other branch/i : /保留.*其他分支/);
      assert.match(description, english ? /ignored files/i : /忽略文件/);
      assert.match(description, /worktree\/task/);
      const confirm = dialog.getByTestId("worktree-discard-confirm");
      const blocked = [
        [
          "Switched worktree has uncommitted changes; commit or stash them before deleting",
          /提交.*Stash/,
          /commit or stash.*untracked files/i,
        ],
        [
          "Task branch is checked out in another worktree; switch branches before deleting",
          /其他目录.*切换分支/,
          /switch branches.*other directory/i,
        ],
        [
          "Worktree branch has changed during deletion; preserve the newer work",
          /保留的分支.*变化/,
          /branch to keep.*changed/i,
        ],
        ["Git operation is already in progress: locked", /工作树已锁定/, /worktree is locked/i],
        ...["BISECT_START", "sequencer"].map((marker) => [
          `Git operation is already in progress: ${marker}`,
          new RegExp(`Git 操作.*${marker}.*重试`),
          new RegExp(`Git operation.*${marker}.*retry`, "i"),
        ]),
      ];
      for (const [failArchive, zh, en] of blocked) {
        await configure({ failArchive });
        await confirm.press("Enter");
        await dialog
          .getByRole("alert")
          .filter({ hasText: english ? en : zh })
          .waitFor();
      }
      assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth));
      await configure({ failArchive: false });
      await confirm.click();
      await dialog.waitFor({ state: "detached" });
      const requests = (await calls()).filter((call) => call.method === "archive");
      assert.equal(requests.length, blocked.length + 1);
      for (const { params } of requests) {
        assert.deepEqual(params.discard, {
          branch: "worktree/task",
          checkoutPath: "/fixture/worktrees/task",
        });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });
  await t.test(
    "项目工作树内删除：错误可重试，成功自动返回刷新列表，只需一次确认，窄屏可操作",
    async () => {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await load();
        await configure({ sessionMissing: true });
        await openProjectWorktrees();
        const management = page.getByTestId("project-worktree-management-dialog");
        await management.getByTestId("project-worktree-delete").click();
        await management.getByTestId("worktree-session-missing").waitFor();
        assert.equal(
          await management.getByTestId("worktree-open-commit-review").isDisabled(),
          true,
        );
        const confirmation = page.getByTestId("worktree-discard-dialog");
        assert.match(await confirmation.innerText(), /删除这个工作树/);
        assert.doesNotMatch(await confirmation.innerText(), /强制删除/);
        assert.match(await confirmation.innerText(), /所有聊天记录也会删除/);
        assert.doesNotMatch(await confirmation.innerText(), /保留.*其他分支/);
        assert.match(await confirmation.innerText(), /会话诊断文件及托管环境的私有数据和缓存/);
        assert.doesNotMatch(await confirmation.innerText(), /聊天记录保留/);
        assert.match(await confirmation.innerText(), /\/fixture\/worktrees\/task/);
        await confirmation.getByRole("button", { name: "取消", exact: true }).click();
        assert.equal(
          (await calls()).some((call) => call.method === "archive"),
          false,
        );
        await configure({ failArchive: true });
        await management.getByTestId("worktree-discard").click();
        await confirmation.getByTestId("worktree-discard-confirm").click();
        await confirmation.getByRole("alert").getByText("fixture-archive-failed").waitFor();
        await configure({ failArchive: false });
        await confirmation.getByTestId("worktree-discard-confirm").click();
        await confirmation.waitFor({ state: "hidden" });
        await management.getByText("暂无工作树", { exact: true }).waitFor();
        assert.equal(await management.getByTestId("project-worktree-delete").count(), 0);
        assert.equal(
          await management.getByRole("button", { name: "返回项目工作树", exact: true }).count(),
          0,
        );
        const requests = (await calls()).filter((call) => call.method === "archive");
        assert.equal(requests.length, 2, "一次失败和一次重试成功，不需要第二次删除");
        const request = requests.at(-1).params;
        assert.deepEqual(request.discard, {
          branch: "worktree/task",
          checkoutPath: "/fixture/worktrees/task",
        });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
    },
  );
  await t.test("没有忽略文件时快照仍可查看，释放目录后条目仍保留在项目工作树", async () => {
    await load();
    await configure({ ignoredCount: 0 });
    await openProjectWorktrees();
    const management = page.getByTestId("project-worktree-management-dialog");
    await management.getByRole("button", { name: "工作树管理", exact: true }).click();
    await management.getByRole("checkbox").check();
    await management.getByRole("button", { name: "保存快照并释放目录", exact: true }).click();
    const snapshot = management.getByTestId("worktree-snapshot-summary");
    await snapshot.getByText("已保存的工作树快照", { exact: true }).waitFor();
    await snapshot.getByText("snapshot", { exact: true }).waitFor();
    assert.equal(await snapshot.getByTestId("worktree-ignored-omissions").count(), 0);
    await management.getByRole("button", { name: "返回项目工作树", exact: true }).click();
    await management.getByText("目录已释放，快照可恢复", { exact: true }).waitFor();
    assert.equal(await management.getByTestId("project-worktree-delete").count(), 1);
    assert.equal(
      (await calls()).some((call) => call.method === "archiveTask"),
      false,
    );
  });
}
