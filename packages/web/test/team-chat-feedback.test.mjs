import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const excluded =
  /ProtoScope|private-room|private-text|private-role|other-session-|current-backend-session|E:\//iu;
const projectPrefix = "project-sidebar-team-room-";
const freePrefix = "sidebar-team-room-";

async function createRoom(page, project) {
  const el = (id) => page.getByTestId(id);
  await el(
    project ? "project-new-team-group-local:E:/ProtoScope" : "team-chat-open-builder",
  ).click();
  await el("team-chat-builder").waitFor();
  // 群聊创建页使用自绘下拉菜单，原生 selectOption 无法在触发按钮上选择。
  const select = el(project ? "team-builder-isolation-select" : "team-builder-project-select");
  await select.click();
  await page.getByRole("option", { name: project ? /Worktree/ : /自由群|Free group/ }).click();
  assert.equal(await select.getAttribute("data-value"), project ? "worktree" : "");
  await el("team-builder-name-input").fill(project ? "private-room-bound" : "private-room-free");
  await el("team-builder-add-custom-role-toggle").click();
  await el("team-builder-custom-role-name").fill("private-role");
  await el("team-builder-custom-role-confirm").click();
  await el("team-builder-create-btn").click();
  await el("team-chat-room").waitFor();
  const prefix = project ? projectPrefix : freePrefix;
  const row = page
    .locator(`[data-testid^="${prefix}"]`)
    .filter({ hasText: project ? "private-room-bound" : "private-room-free" });
  return (await row.getAttribute("data-testid")).slice(prefix.length);
}

async function openMenu(page, prefix, roomId) {
  await page.getByTestId(prefix + roomId).click({ button: "right" });
  await page.getByTestId("sidebar-team-room-ctx-delete-" + roomId).waitFor();
  return page.getByTestId("sidebar-team-room-ctx-feedback-" + roomId);
}

const feedback = (page) => page.evaluate(() => globalThis.__teamFeedback);

async function openDraft(page, prefix, id, label = "反馈问题") {
  const item = await openMenu(page, prefix, id);
  assert.equal(await item.count(), 1);
  assert.equal(await item.innerText(), label);
  assert.equal(
    await page.getByRole("menuitem").last().getAttribute("data-testid"),
    "sidebar-team-room-ctx-feedback-" + id,
  );
  await item.click();
  await item.waitFor({ state: "detached" });
  const description = page.getByRole("dialog").locator("textarea");
  await description.waitFor();
  await page.waitForFunction(
    (id) => document.querySelector('[role="dialog"] textarea')?.value.includes(id),
    id,
  );
  const text = await description.inputValue();
  assert.doesNotMatch(text, excluded);
  assert.equal(await page.getByTestId("feedback-logs-opt-in").getAttribute("aria-checked"), "true");
  return { description, text };
}

test(
  "team sidebar feedback targets the selected room without leaking active task context",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const fixture = `http://127.0.0.1:${port}/test/fixtures/team-chat.html`;
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(12000);
    await page.goto(fixture);
    const disabled = await createRoom(page, true);
    assert.equal(await (await openMenu(page, projectPrefix, disabled)).count(), 0);
    await page.goto(fixture + "?feedback");
    const id = await createRoom(page, true);
    assert.equal(
      await page.getByTestId("team-fixture-active-model").textContent(),
      "other-session-display",
    );
    await page.getByTestId("team-room-input").fill("模拟审批 private-text");
    await page.getByTestId("team-room-send-btn").click();
    await page.locator('[data-testid^="team-approval-approve-always-"]').first().waitFor();
    await page.getByTestId("team-room-back-btn").click();
    const free = await createRoom(page, false);
    const { description, text: draft } = await openDraft(page, projectPrefix, id);
    assert.ok(draft.startsWith("群聊问题"));
    assert.ok(draft.includes(`群 ID ${id} · 第 1 段 · 消息序号 1`));
    assert.ok(draft.includes("成员 5 · 待审批 1 · 限流 0"));
    assert.ok(!draft.includes(free));
    assert.match(draft, /独立工作树/u);
    assert.match(draft, /遇到的问题/u);
    assert.match(draft, /期望结果/u);
    assert.deepEqual(await feedback(page), { created: [], urls: [], archiveSteps: [] });
    await description.fill(draft + "\n补充审批流程细节");
    await page.getByTestId("feedback-open-github").click();
    const github = new URL((await feedback(page)).urls[0]);
    assert.equal(github.pathname, "/lemon-casino/LemonCode/issues/new");
    assert.ok(github.searchParams.get("body").includes(id));
    assert.match(github.searchParams.get("body"), /补充审批流程细节/u);
    assert.doesNotMatch([...github.searchParams.values()].join("\n"), excluded);
    const dialog = page.getByRole("dialog");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal((await feedback(page)).created.length, 0);
    assert.match(await page.getByTestId("team-chat-room").innerText(), /private-room-free/);

    // 切到自由群，已取消的另一个群的草稿不应被带回。
    const { text: freeDraft } = await openDraft(page, freePrefix, free);
    assert.match(freeDraft, /自由群/u);
    assert.ok(!freeDraft.includes(id));
    assert.ok(!freeDraft.includes("补充审批流程细节"));
    const submit = dialog.getByRole("button", { name: "提交反馈", exact: true });
    await submit.click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => globalThis.__teamFeedback.archiveSteps.includes("cleanup"));
    assert.deepEqual((await feedback(page)).archiveSteps, ["prepare", "upload", "cleanup"]);

    await openDraft(page, projectPrefix, id);
    await description.fill(draft + "\n只提交问题描述");
    await page.getByTestId("feedback-logs-opt-in").click();
    await submit.click();
    await page.waitForFunction(() => globalThis.__teamFeedback.created.length === 2);
    const sent = await feedback(page);
    assert.deepEqual(sent.archiveSteps, ["prepare", "upload", "cleanup"]);
    assert.ok(sent.created[0].description.includes(free));
    assert.ok(sent.created[1].description.includes(id));
    assert.match(sent.created[1].description, /只提交问题描述/u);
    for (const ticket of sent.created) {
      assert.equal(ticket.type, "bug");
      assert.equal(ticket.module, "Agent任务执行失败");
      assert.equal(ticket.severity, "P2-中");
      assert.equal(ticket.device.agentModel, undefined);
      assert.equal(ticket.device.agentModelDisplay, undefined);
      assert.doesNotMatch(JSON.stringify(ticket), excluded);
    }

    await page.goto(fixture + "?feedback&locale=en-US");
    const enFree = await createRoom(page, false);
    const { text: enDraft } = await openDraft(page, freePrefix, enFree, "Report issue");
    assert.match(enDraft, /Expected result/u);
    await page.setViewportSize({ width: 390, height: 844 });
    // 断点切换时 Dialog 有宽度过渡，按最终可见范围同步，不能断言上一帧的桌面宽度。
    await page.waitForFunction(() => {
      const node = document.querySelector('[role="dialog"]');
      const rect = node?.getBoundingClientRect();
      return (
        rect && rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth
      );
    });
    await page.getByTestId("feedback-logs-opt-in").click();
    await dialog.getByRole("button", { name: "Submit feedback", exact: true }).click();
    await page.waitForFunction(() => globalThis.__teamFeedback.created.length === 1);
    assert.deepEqual((await feedback(page)).archiveSteps, []);
    assert.deepEqual(errors, []);
  },
);
