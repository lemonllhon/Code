import assert from "node:assert/strict";
import test from "node:test";
import { launchPromptManagementFixture } from "./prompt-management-e2e-fixture.mjs";

test(
  "the submitted prompt shows a match indicator and omits run history",
  {
    timeout: 150_000,
  },
  async (t) => {
    const { page, errors } = await launchPromptManagementFixture(t, { promptRun: true });
    await page.waitForLoadState("load", { timeout: 30_000 });
    await page.waitForFunction(() => typeof window.renderPromptRun === "function", undefined, {
      polling: 50,
    });
    const selection = { providerId: "oauth:fixture", modelId: "fixture-model" };
    const prompt = {
      planId: "plan",
      promptId: "prompt",
      title: "Review",
      promptTitle: "Review",
      version: 1,
      content: "Review the diff.",
      selection,
    };
    const turn = { turnId: "turn", createdAt: 1 };
    const header = {
      ...turn,
      kind: "turnHeader",
      rowId: 1,
      createdAtSeq: 1,
      origin: "userInput",
      state: "completedSuccess",
      startedAt: 1,
      endedAt: 2,
      directoryInstructions: [
        {
          directory: "/fixture/app",
          memberRoot: "/fixture/app",
          label: "App",
          path: "/fixture/app/AGENTS.md",
          revision: "fixture-version-written",
          status: "loaded",
        },
      ],
    };
    const user = {
      ...turn,
      kind: "userInput",
      rowId: 2,
      createdAtSeq: 2,
      origin: "realUser",
      entityId: "user",
      text: "Start review",
      promptInstruction: prompt,
    };
    const assistant = {
      ...turn,
      kind: "assistantText",
      rowId: 5,
      createdAtSeq: 5,
      text: "Done",
      state: "complete",
    };
    const request = { ...selection, instruction: prompt };
    const render = (promptRequests, users = [user]) =>
      page.evaluate(
        (rows) => window.renderPromptRun(rows),
        [{ ...header, promptRequests }, ...users, assistant],
      );
    await render(undefined);
    await page.getByText(assistant.text, { exact: true }).waitFor();
    assert.equal(
      await page.getByText("Directory rules used in this turn", { exact: true }).count(),
      0,
    );
    assert.equal(await page.getByText("/fixture/app/AGENTS.md", { exact: true }).count(), 0);
    assert.equal(await page.getByText("fixture-vers", { exact: true }).count(), 0);
    const version = page
      .getByRole("button")
      .filter({ hasText: "Review · version 1 · oauth:fixture" });
    const marker = version.locator("[data-prompt-run-match]");
    const applied = version.getByText("Applied", { exact: true });
    const history = page.getByText("Instructions used by this run", { exact: true });
    await version.waitFor();
    assert.equal(await version.getAttribute("aria-expanded"), "false");
    assert.equal(await marker.count(), 0);
    assert.equal(await applied.count(), 0);
    await version.press("Enter");
    await page.getByText(prompt.content, { exact: true }).waitFor();
    assert.equal(await version.getAttribute("aria-expanded"), "true");

    await render([request]);
    await marker.waitFor();
    await applied.waitFor();
    assert.ok(await applied.evaluate((element) => element.getBoundingClientRect().width > 8));
    assert.equal(await version.count(), 1);
    assert.equal(await page.getByText(prompt.content, { exact: true }).count(), 1);
    assert.equal(await history.count(), 0);
    assert.equal(
      await page.getByRole("button", { name: /The latest request used this prompt/ }).count(),
      1,
    );
    assert.notEqual(
      await marker.evaluate((element) => getComputedStyle(element).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );

    await render([request, { ...request, providerId: "api:fixture" }]);
    await marker.waitFor({ state: "hidden" });
    assert.equal(await applied.count(), 0);
    assert.equal(await history.count(), 0);
    assert.equal(
      await page.getByText("Review · version 1 · api:fixture", { exact: false }).count(),
      0,
    );

    await render([request]);
    await marker.waitFor();
    await render([
      request,
      { ...selection, instruction: { ...prompt, version: 2, content: "Review the tests." } },
    ]);
    await marker.waitFor({ state: "hidden" });
    assert.equal(await page.getByText("Review · version 2", { exact: false }).count(), 0);
    assert.equal(await page.getByText("Review the tests.", { exact: true }).count(), 0);
    assert.equal(await page.getByText(prompt.content, { exact: true }).count(), 1);

    await render([request]);
    await marker.waitFor();
    await render([request, { ...selection, providerId: "api:fixture", instruction: null }]);
    await marker.waitFor({ state: "hidden" });
    assert.equal(await page.getByText(/Switched to standing instructions only/).count(), 0);

    await render(
      [request],
      [
        user,
        {
          ...user,
          rowId: 4,
          createdAtSeq: 4,
          entityId: "guide",
          text: "Guide",
          promptInstruction: undefined,
        },
      ],
    );
    await page.getByText("Guide", { exact: true }).waitFor();
    assert.equal(await history.count(), 0);
    assert.equal(await page.locator("[data-prompt-run-match]").count(), 0);

    await render(
      [request],
      [{ ...user, text: "Review with no preset", promptInstruction: undefined }],
    );
    await page.getByText("Review with no preset", { exact: true }).waitFor();
    assert.equal(await history.count(), 0);
    assert.equal(await version.count(), 0);
    assert.equal(await page.locator("[data-prompt-run-match]").count(), 0);
    assert.deepEqual(errors, []);
  },
);
