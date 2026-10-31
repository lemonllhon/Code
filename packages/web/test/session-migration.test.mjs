import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "settings and onboarding migrate Claude, Codex and uploaded ChatGPT history",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const url = `http://127.0.0.1:${port}/test/fixtures/session-migration.html`;
    const choose = async (name) => {
      await page.getByTestId("session-migration-source").click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    const scan = () => page.getByRole("button", { name: "扫描候选会话", exact: true }).click();
    const upload = (json) =>
      page.getByTestId("session-migration-json").setInputFiles({
        name: "conversations.json",
        mimeType: "application/json",
        buffer: Buffer.from(json),
      });
    const calls = () => page.evaluate(() => window.__sessionMigration.calls);
    await page.goto(url);
    await scan();
    await page.getByText("claude conversation", { exact: true }).waitFor();
    await choose("Codex");
    assert.equal(await page.getByText("claude conversation", { exact: true }).count(), 0);
    await scan();
    await page.getByText("codex conversation", { exact: true }).click();
    await page.getByRole("button", { name: "导入已选会话", exact: true }).click();
    await page.waitForFunction(() =>
      window.__sessionMigration.calls.some((c) => c.provider === "codex" && c.sessionIds),
    );
    await choose("ChatGPT");
    assert.equal(
      await page.getByRole("button", { name: "扫描候选会话", exact: true }).isDisabled(),
      true,
    );
    await upload('[{"id":"chat-1"}]');
    await page.getByRole("button", { name: "选择目录", exact: true }).click();
    assert.equal(
      await page.getByTestId("session-migration-target").inputValue(),
      "/fixture/chosen",
    );
    await scan();
    await page.getByText("chatgpt conversation", { exact: true }).click();
    await page.getByRole("button", { name: "导入已选会话", exact: true }).click();
    await page.waitForFunction(() =>
      window.__sessionMigration.calls.some((c) => c.provider === "chatgpt" && c.sessionIds),
    );
    const imported = (await calls()).find((c) => c.provider === "chatgpt" && c.sessionIds);
    assert.equal(imported.workspacePath, "/fixture/chosen");
    assert.equal(imported.chatgptJson, '[{"id":"chat-1"}]');
    await upload("invalid");
    assert.equal(await page.getByText("chatgpt conversation", { exact: true }).count(), 0);
    await scan();
    await page.getByText(/读取历史会话失败/).waitFor();
    await choose("Codex");
    await page.evaluate(() => {
      window.__sessionMigration.hold = true;
    });
    await scan();
    assert.equal(await page.getByTestId("session-migration-source").isDisabled(), true);
    await page.getByRole("button", { name: "Change workspace", exact: true }).click();
    await page.evaluate(() => {
      window.__sessionMigration.hold = false;
      window.__sessionMigration.release();
    });
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="session-migration-source"]').disabled,
    );
    assert.equal(
      await page.getByText("codex conversation", { exact: true }).count(),
      0,
      "stale scan must not populate a new workspace",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await choose("ChatGPT");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    const artifacts = fileURLToPath(
      new URL("../../../.artifacts/session-migration/", import.meta.url),
    );
    await mkdir(artifacts, { recursive: true });
    await page.screenshot({ path: `${artifacts}/mobile.png`, fullPage: true });
    await page.goto(`${url}?onboarding&english&dark`);
    await choose("Codex");
    await page.getByRole("button", { name: "Scan sessions", exact: true }).click();
    await page.getByText("Fixture project", { exact: true }).click();
    await page.getByRole("button", { name: "Import onboarding selection", exact: true }).click();
    await page.waitForFunction(() =>
      window.__sessionMigration.calls.some((c) => c.provider === "codex" && c.sessionIds),
    );
    await choose("ChatGPT");
    await upload("[]");
    await page.getByTestId("session-migration-target").fill("/fixture/chatgpt");
    await page.getByRole("button", { name: "Scan sessions", exact: true }).click();
    await page.getByText("Fixture project", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await page.screenshot({ path: `${artifacts}/onboarding.png`, fullPage: true });
    await page.goto(`${url}?web`);
    assert.equal(await page.getByTestId("session-migration-source").isDisabled(), true);
    assert.deepEqual(errors, []);
  },
);
