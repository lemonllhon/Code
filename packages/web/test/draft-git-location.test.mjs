import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "draft actions and first send follow the current Host Git and workset capabilities",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(12_000);
      page.setDefaultNavigationTimeout(45_000);
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?projectless&git-locations`,
        );
        await page.getByRole("button", { name: "Project draft", exact: true }).click();
        const mode = page.getByTestId("draft-execution-mode");
        const input = page.getByTestId("v4-composer-input");
        const send = page.getByTestId("v4-composer-send");
        await mode.waitFor();
        await page.evaluate(() => window.__projectlessSend.setGitState("pending"));
        await input.fill("Awaiting Git");
        assert.equal(await send.isDisabled(), true);
        await mode.click();
        assert.equal(await page.getByRole("option").count(), 1);
        await page.keyboard.press("Escape");
        await page.evaluate(() => window.__projectlessSend.setGitState("error"));
        const retry = page
          .getByTestId("draft-execution-controls")
          .getByRole("button", { name: "重试" });
        await retry.waitFor();
        assert.equal(await send.isDisabled(), true);
        await retry.click();
        await retry.waitFor({ state: "detached" });
        await page.waitForFunction(
          () => !document.querySelector('[data-testid="v4-composer-send"]').disabled,
        );
        await page.evaluate(() => window.__projectlessSend.setGitState("missing"));
        await mode.waitFor({ state: "hidden" });
        await send.click();
        await page.waitForFunction(() =>
          window.__projectlessSend.commands.some(
            ({ payload }) =>
              payload.firstInput?.text === "Awaiting Git" &&
              payload.execution.mode === "local" &&
              !payload.execution.executionSetId,
          ),
        );
        await page.evaluate(() => window.__projectlessSend.setGitState("folder"));
        await page.evaluate(() => window.__projectlessSend.removeWorksetMember());
        await mode.click();
        await page.getByRole("option", { name: "工作集", exact: true }).waitFor();
        assert.equal(
          await page.getByRole("option", { name: "独立工作树", exact: true }).count(),
          0,
        );
        await page.getByRole("option", { name: "工作集", exact: true }).click();
        await page.getByTestId("draft-execution-set").waitFor();
        await page.getByRole("listbox").waitFor({ state: "detached" });
        await page.evaluate(() => window.__projectlessSend.setGitState("repo"));
        await mode.press("Enter");
        await page.getByRole("option", { name: "独立工作树", exact: true }).click();
        await page.getByText("独立工作树", { exact: true }).first().waitFor();
        await page.getByRole("listbox").waitFor({ state: "detached" });
        await page.evaluate(() => window.__projectlessSend.setGitState("missing"));
        await input.fill("Explicit choice");
        assert.equal(await send.isDisabled(), true);
        await mode.press("ArrowDown");
        await page.getByRole("listbox").waitFor();
        assert.equal(
          await page.getByRole("option", { name: "独立工作树", exact: true }).count(),
          0,
        );
        await page.getByRole("option", { name: "源目录", exact: true }).click();
        await send.click();
        await page.waitForFunction(() =>
          window.__projectlessSend.commands.some(
            ({ payload }) =>
              payload.firstInput?.text === "Explicit choice" && payload.execution.mode === "local",
          ),
        );
        await page.evaluate(() => window.__projectlessSend.setGitState("folder"));
        await page.evaluate(() => window.__projectlessSend.failWorkset());
        await mode.waitFor({ state: "hidden" });
      } finally {
        await page.close();
      }
    }
  },
);

test(
  "a new collaboration workset with managed project defaults requires a local choice for this draft",
  { timeout: 90_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    try {
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?projectless&git-locations&managed-workset`,
        { waitUntil: "commit" },
      );
      await page
        .getByRole("button", { name: "Project draft", exact: true })
        .click({ timeout: 60_000 });
      const input = page.getByTestId("v4-composer-input");
      await input.fill("Explicit local workset");
      const allow = page.getByRole("button", { name: "本次使用本机环境", exact: true });
      await allow.waitFor({ timeout: 5000 });
      const send = page.getByTestId("v4-composer-send");
      assert.equal(await send.isDisabled(), true);
      await allow.click();
      await send.click();
      const result = await page.waitForFunction(
        () =>
          window.__projectlessSend.commands.find(
            ({ payload }) => payload.firstInput?.text === "Explicit local workset",
          )?.payload.execution,
      );
      assert.equal((await result.jsonValue()).environmentPolicy, "local");
      assert.equal((await result.jsonValue()).collaboration, true);
    } finally {
      await page.close();
    }
  },
);

test("a split draft reads its own repository before first send", { timeout: 90_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage();
  try {
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?projectless&split-draft`,
      { waitUntil: "commit" },
    );
    const openProject = page.getByRole("button", { name: "Project draft", exact: true });
    await openProject.click({ timeout: 60_000 });
    await page.getByTestId("v4-composer-input").fill("Split first message");
    await page.waitForFunction(
      () => window.__projectlessSend.paneSummaryReads.length > 0,
      undefined,
      { timeout: 5000 },
    );
    await page.getByTestId("v4-composer-send").click();
    const execution = await page.waitForFunction(
      () =>
        window.__projectlessSend.commands.find(
          ({ payload }) => payload.firstInput?.text === "Split first message",
        )?.payload.execution,
    );
    assert.equal((await execution.jsonValue()).mode, "worktree");
    assert.deepEqual(await page.evaluate(() => window.__projectlessSend.paneSummaryReads), [
      "/fixture/project",
    ]);
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?projectless&split-draft&split-read-error`,
      { waitUntil: "commit" },
    );
    await openProject.click({ timeout: 60_000 });
    await page.getByTestId("v4-composer-input").fill("After split read error");
    await page.getByTestId("draft-execution-mode").click({ timeout: 5000 });
    await page.getByRole("option", { name: "源目录", exact: true }).click();
    await page.getByTestId("v4-composer-send").click();
    const fallback = await page.waitForFunction(
      () =>
        window.__projectlessSend.commands.find(
          ({ payload }) => payload.firstInput?.text === "After split read error",
        )?.payload.execution,
    );
    assert.equal((await fallback.jsonValue()).mode, "local");
  } finally {
    await page.close();
  }
});
