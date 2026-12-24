import assert from "node:assert/strict";

/** 群聊工作台第 8–10 步：侧栏群聊行操作、归档/还原与删除预览/部分清理重试（原页面上下文内按序执行）。 */
export async function runTeamChatHubLifecycleChecks(page, width) {
  const el = (id) => page.getByTestId(id);
  const dialog = el("team-room-delete-dialog");
  const confirm = el("team-room-delete-confirm");
  const archivedCard = page
    .locator('[data-testid^="team-room-card-"]')
    .filter({ hasText: "仅归档群" });
  const archive = archivedCard.getByRole("button", { name: "归档群聊" });
  const releaseOldResponses = () =>
    page.evaluate(async () => {
      window.dispatchEvent(new Event("team-fixture:release-old-data"));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  // 8. 桌面侧栏项目内嵌群聊行、右键菜单（重命名/删除）与项目「+群」快捷建群入口验证
  if (width >= 1024) {
    const projectRoomsBox = el("project-team-rooms-local:E:/ProtoScope");
    await projectRoomsBox.waitFor();
    const nestedRoomBtn = projectRoomsBox
      .locator('[data-testid^="project-sidebar-team-room-"]')
      .first();
    await nestedRoomBtn.click({ button: "right" });
    const renameMenuItem = page.locator('[data-testid^="sidebar-team-room-ctx-rename-"]').first();
    await renameMenuItem.waitFor();
    await renameMenuItem.click();
    const renameInput = page.locator('[data-testid^="sidebar-team-room-rename-input-"]').first();
    await renameInput.fill("ProtoScope 联调小队");
    await renameInput.press("Enter");
    await projectRoomsBox.getByText("ProtoScope 联调小队").waitFor();

    const sidebarDelete = page.locator('[data-testid^="sidebar-team-room-ctx-delete-"]').first();
    await nestedRoomBtn.click({ button: "right" });
    await sidebarDelete.click();
    await confirm.waitFor();
    assert.match(await dialog.innerText(), /ProtoScope 联调小队/);
    assert.match(await dialog.innerText(), /0 个成员会话/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await nestedRoomBtn.click({ button: "right" });
    await sidebarDelete.click();
    await confirm.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await nestedRoomBtn.waitFor({ state: "detached" });

    await el("project-new-team-group-local:E:/ProtoScope").click();
    await el("team-chat-builder").waitFor();
    assert.equal(
      await el("team-builder-project-select").getAttribute("data-value"),
      "local:E:/ProtoScope",
    );
    await el("team-builder-role-chip-sec_auditor").waitFor();
    await el("team-builder-name-input").fill("仅归档群");
    await el("team-builder-create-btn").click();
    await el("team-room-back-btn").click();
    await nestedRoomBtn.click({ button: "right" });
    await page.getByRole("menuitem", { name: "归档群聊" }).click();
    await nestedRoomBtn.waitFor({ state: "detached" });
    assert.equal(await dialog.count(), 0);
  } else {
    await el("team-room-back-btn").click();
    await page.setViewportSize({ width: 320, height: 860 });
    await el("team-chat-open-builder").click();
    await el("team-builder-name-input").fill("仅归档群");
    await el("team-builder-create-btn").click();
    await el("team-room-back-btn").click();
    await archive.click();
  }

  // 9. 归档可还原，也可再次确认删除。已归档筛选不能当成新建群的工作区。
  const archived = page.getByRole("button", { name: "已归档", exact: true });
  const active = page.getByRole("button", { name: "全部群聊", exact: true });
  await archivedCard.waitFor({ state: "detached" });
  await archived.click();
  await page.getByText("无法加载群聊列表。").waitFor();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await archivedCard.getByRole("button", { name: "还原群聊" }).click();
  await page.getByText("暂无已归档的群聊。").waitFor();
  await active.click();
  await archive.click();
  await archivedCard.waitFor({ state: "detached" });
  await archived.click();
  await archivedCard.getByRole("button", { name: "删除群聊" }).click();
  await confirm.waitFor();
  assert.match(await dialog.innerText(), /仅归档群/);
  await confirm.click();
  await dialog.getByText(/群聊未能完全删除/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await archivedCard.getByText("清理未完成").waitFor();
  assert.equal(await archivedCard.getByRole("button", { name: "还原群聊" }).count(), 0);
  assert.equal(await archivedCard.getByRole("button", { name: "进入群聊" }).count(), 0);
  await archivedCard.getByRole("button", { name: "继续清理" }).click();
  await confirm.click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText("暂无已归档的群聊。").waitFor();
  await releaseOldResponses();
  assert.equal(await archivedCard.count(), 0);
  await el("team-chat-open-builder").click();
  assert.equal(
    await el("team-builder-project-select").getAttribute("data-value"),
    "local:E:/zcode-full",
  );
  await page.getByRole("button", { name: "返回工作台" }).click();

  // 10. 工作台预览失败可重试，取消不删除，部分清理失败保留原群且只能查看或重试。
  const worktreeCard = page
    .locator('[data-testid^="team-room-card-"]')
    .filter({ hasText: "zcode-full 登录模块交付小队" });
  const erase = worktreeCard.getByRole("button", { name: "删除群聊" });
  await erase.click();
  const retryPreview = dialog.getByRole("button", { name: "重新获取" });
  await retryPreview.waitFor();
  assert.match(await dialog.innerText(), /无法安全删除/);
  assert.equal(await confirm.count(), 0);
  await retryPreview.click();
  await confirm.waitFor();
  const preview = await dialog.innerText();
  assert.match(preview, /zcode-full 登录模块交付小队/);
  assert.match(preview, /4 位成员/);
  assert.match(preview, /3 个成员会话/);
  assert.match(preview, /59 条内部消息/);
  assert.match(preview, /保留.*工作树/);
  assert.match(preview, /停止.*待确认.*后台任务.*删除/);
  assert.equal(await confirm.innerText(), "停止并彻底删除");
  assert.match(preview, /无法恢复/);
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  const fitsViewport = (node) =>
    node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth;
  assert.ok(await dialog.evaluate(fitsViewport));
  await dialog.getByRole("button", { name: "取消" }).click();
  await dialog.waitFor({ state: "detached" });
  await erase.click();
  await confirm.evaluate((button) => {
    button.click();
    button.click();
  });
  await dialog.getByRole("alert").waitFor();
  assert.match(await dialog.innerText(), /原工作区/);
  await dialog.getByText(/已清理 1.*共 3/).waitFor();
  assert.match(await dialog.innerText(), /内部消息数暂不可用/);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await worktreeCard.getByText("清理未完成").waitFor();
  assert.equal(await worktreeCard.getByRole("button", { name: "归档群聊" }).count(), 0);
  await worktreeCard.getByRole("button", { name: "进入群聊" }).click();
  await el("team-room-deletion-pending").waitFor();
  await el("team-room-timeline").waitFor();
  assert.equal(await el("team-room-input").count(), 0);
  assert.equal(await el("team-room-right-panel").count(), 0);
  await el("team-room-deletion-pending").getByRole("button", { name: "继续清理" }).click();
  await dialog.getByText(/已清理 1.*共 3/).waitFor();
  assert.match(await dialog.innerText(), /停止.*待确认.*后台任务.*删除/);
  assert.equal(await confirm.innerText(), "停止并彻底删除");
  await confirm.click();
  await dialog.waitFor({ state: "detached" });
  await el("team-chat-quick-input").waitFor();
  assert.equal(await worktreeCard.count(), 0);
  await releaseOldResponses();
  assert.equal(await worktreeCard.count(), 0, "迟到的更新不能让已删除的群再次显示");
  assert.equal(await el("team-chat-room").count(), 0);
  if (width === 390) await page.setViewportSize({ width, height: 860 });
}
