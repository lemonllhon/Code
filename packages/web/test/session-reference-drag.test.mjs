import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const origin = { workspacePath: "/fixture/origin" };
const worktree = { workspacePath: "/fixture/worktrees/a" };
const remote = {
  workspacePath: "/remote/other-project",
  workspaceIdentity: "other-remote-project",
  remoteSessionId: "remote-folder-session",
};
const cases = [
  { name: "同项目会话", source: origin, accepted: true },
  { name: "不同项目", source: { workspacePath: "/fixture/other" }, accepted: true },
  {
    name: "本地不同 identity",
    source: { ...origin, workspaceIdentity: "local-project" },
    accepted: true,
  },
  { name: "不同工作树", source: worktree, worktree: true, accepted: true },
  { name: "工作树到主目录", source: worktree, accepted: true },
  { name: "主目录到工作树", source: origin, worktree: true, accepted: true },
  { name: "新会话草稿", source: origin, draft: true, accepted: true },
  { name: "同远程 Host 不同项目", source: remote, remote: true, accepted: true },
  {
    name: "不同远程 Host",
    source: { ...remote, remoteSessionId: "another-host" },
    remote: true,
    accepted: false,
  },
  { name: "会话自身", source: origin, self: true, accepted: false },
];

async function startDrag(page, mode, source, sessionId = "sess_source") {
  await page.evaluate(
    ({ source, mode, sessionId }) => {
      const drag = globalThis.__sessionReferenceDrag;
      drag.begin({ ...source, sessionId, title: "引用标题" });
      if (mode === "native") drag.native("dragover");
      else drag.pointerMove();
    },
    { source, mode, sessionId },
  );
}
async function drop(page, mode) {
  await page.evaluate((mode) => {
    const drag = globalThis.__sessionReferenceDrag;
    if (mode === "native") drag.native("drop");
    else drag.pointerDrop();
  }, mode);
}
async function phase(page, value) {
  await page.waitForFunction(
    (value) => document.querySelector("main").dataset.sessionReferencePhase === value,
    value,
  );
}

test("同 Host 所有项目与工作树可拖放引用，拒绝自身与其他 Host", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(60_000);
  const url = `http://127.0.0.1:${port}/test/fixtures/conversation-send.html`;
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const mode of ["native", "pointer"]) {
    for (const scenario of cases) {
      await t.test(`${mode} ${scenario.name}`, async () => {
        const query = new URLSearchParams({ sessionReference: "", session: "sess_target" });
        if (!scenario.draft) query.set("existing", "");
        if (scenario.worktree) query.set("worktree", "");
        if (scenario.remote) query.set("remoteAttachments", "");
        await page.goto(`${url}?${query}`);
        const editor = page.getByTestId("v4-composer-input");
        await editor.fill("保留原有草稿 ");
        await page.waitForFunction(() => Boolean(globalThis.__sessionReferenceDrag));
        await startDrag(page, mode, scenario.source, scenario.self ? "sess_target" : "sess_source");
        if (scenario.accepted) {
          await phase(page, "candidate");
          await phase(page, "armed");
        } else {
          // 验证产品的 1500ms 阈值过去后，拒绝路径仍不能出现引用提示。
          await page.waitForTimeout(1650);
          await phase(page, "idle");
        }
        await drop(page, mode);
        if (scenario.accepted) {
          await editor.locator('[data-mention-id="session:sess_source"]').waitFor();
          assert.match(await editor.innerText(), /保留原有草稿/);
          const draft = await page.evaluate(() => globalThis.__sendFixture.referenceDraft());
          assert.match(draft.text, /\(#sess_source\)/);
        } else {
          assert.equal((await editor.innerText()).trim(), "保留原有草稿");
          assert.equal(await editor.locator("[data-mention-category=sessions]").count(), 0);
        }
        await phase(page, "idle");
        assert.deepEqual(await page.evaluate(() => globalThis.__sendFixture.calls), []);
        await page.evaluate(() => globalThis.__sessionReferenceDrag.end());
      });
    }
    await t.test(`${mode} 提前松开不插入，重复引用不增加 Mention`, async () => {
      await page.goto(`${url}?sessionReference&existing&session=sess_target`);
      const editor = page.getByTestId("v4-composer-input");
      await editor.fill("保留草稿");
      await page.waitForFunction(() => Boolean(globalThis.__sessionReferenceDrag));
      await startDrag(page, mode, origin);
      await drop(page, mode);
      assert.equal(await editor.locator("[data-mention-category=sessions]").count(), 0);
      for (let attempt = 0; attempt < 2; attempt++) {
        await startDrag(page, mode, origin);
        await phase(page, "armed");
        await drop(page, mode);
        await phase(page, "idle");
        assert.equal(await editor.locator("[data-mention-category=sessions]").count(), 1);
        await page.evaluate(() => globalThis.__sessionReferenceDrag.end());
      }
    });
  }
  assert.deepEqual(errors, []);
});
