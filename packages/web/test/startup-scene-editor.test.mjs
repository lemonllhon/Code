import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("startup scene validation and save preserve later edits", { timeout: 90_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/startup-scene-editor.html`, {
    waitUntil: "commit",
  });
  const color = page.getByRole("textbox", { name: "线条颜色" });
  const choose = page.getByRole("button", { name: "自选背景图", exact: true });
  const file = page.getByLabel("自选背景图", { exact: true });
  const builtin = page.getByRole("button", { name: "使用内置背景" });
  const save = page.getByRole("button", { name: "保存动画" });
  const saved = page.getByRole("status", { name: "" });

  async function enterColor(value) {
    await color.fill(value);
    await color.press("Tab");
  }

  async function selectMedia(name, index) {
    assert.equal(await choose.isEnabled(), true);
    await file.setInputFiles({ name, mimeType: "image/png", buffer: Buffer.from("fixture") });
    await page.waitForFunction(
      ([name, index]) => globalThis.startupSceneEditorFixture.mediaRequests[index]?.name === name,
      [name, index],
    );
  }

  async function finishMedia(index, success = true) {
    await page.evaluate(
      ([index, success]) =>
        globalThis.startupSceneEditorFixture.mediaRequests[index].finish(success),
      [index, success],
    );
  }

  async function requestSave(index) {
    await save.click();
    await page.waitForFunction(
      (index) => Boolean(globalThis.startupSceneEditorFixture.saveRequests[index]),
      index,
    );
    return page.evaluate(
      (index) => globalThis.startupSceneEditorFixture.saveRequests[index].settings.scenes.aemeath,
      index,
    );
  }

  async function finishSave(index) {
    await page.evaluate(
      (index) => globalThis.startupSceneEditorFixture.saveRequests[index].finish(true),
      index,
    );
    await save.waitFor();
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll("button")).some(
        (button) => button.textContent === "保存动画" && !button.disabled,
      ),
    );
  }

  await color.waitFor({ timeout: 25_000 });
  await selectMedia("first.png", 0);
  await enterColor("#112233");
  await finishMedia(0);
  await page.getByText("first.png", { exact: true }).waitFor();
  assert.equal(await color.inputValue(), "#112233");

  await selectMedia("older.png", 1);
  await selectMedia("newer.png", 2);
  await finishMedia(2);
  await page.getByText("newer.png", { exact: true }).waitFor();
  await finishMedia(1, false);
  assert.equal(await page.getByRole("alert").count(), 0);
  await selectMedia("discarded.png", 3);
  await builtin.click();
  await page.getByText("内置背景", { exact: true }).waitFor();
  await finishMedia(3);
  assert.equal(await page.getByText("内置背景", { exact: true }).count(), 1);

  await selectMedia("saved.png", 4);
  await finishMedia(4);
  await page.getByText("saved.png", { exact: true }).waitFor();
  const first = await requestSave(0);
  assert.equal(first.accent, "#112233");
  assert.equal(first.image, "custom");
  await enterColor("#010203");
  await finishSave(0);
  assert.equal(await color.inputValue(), "#010203");
  assert.equal(await saved.count(), 0);

  await enterColor("#nothex");
  assert.equal(await color.getAttribute("aria-invalid"), "true");
  await page.getByRole("alert").filter({ hasText: "#RRGGBB" }).waitFor();
  const second = await requestSave(1);
  assert.equal(second.accent, "#010203");
  assert.equal(second.imageId, first.imageId);
  await finishSave(1);
  assert.deepEqual(await page.evaluate(() => globalThis.startupSceneEditorFixture.storedMedia), [
    "saved.png",
  ]);
  await enterColor("#556677");
  assert.equal(await color.getAttribute("aria-invalid"), null);

  const third = await requestSave(2);
  assert.equal(third.accent, "#556677");
  await selectMedia("during-save.png", 5);
  await finishMedia(5);
  await page.getByText("during-save.png", { exact: true }).waitFor();
  await finishSave(2);
  assert.equal(await page.getByText("during-save.png", { exact: true }).count(), 1);
  assert.equal(await saved.count(), 0);

  await enterColor("#broken");
  await page.getByRole("alert").filter({ hasText: "#RRGGBB" }).waitFor();
  await page.getByRole("button", { name: "恢复模板", exact: true }).click();
  assert.equal(await color.getAttribute("aria-invalid"), null);
  assert.equal(await color.inputValue(), "#dea7c9");
});
