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
      (index) => globalThis.startupSceneEditorFixture.saveRequests[index].request.scene,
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

test("HEX Enter retains focus and Escape cancels pending input", { timeout: 45_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/test/fixtures/startup-scene-editor.html`, {
    waitUntil: "commit",
  });
  const color = page.getByRole("textbox", { name: "线条颜色" });
  await color.fill("#123");
  await color.press("Enter");
  assert.equal(await color.getAttribute("aria-invalid"), "true");
  assert.equal(await color.evaluate((input) => input === input.ownerDocument.activeElement), true);
  await color.press("Escape");
  assert.equal(await color.inputValue(), "#dea7c9");
  assert.equal(await color.getAttribute("aria-invalid"), null);
  assert.equal(await color.evaluate((input) => input === input.ownerDocument.activeElement), true);
  await color.fill("#AABBCC");
  await color.press("Enter");
  assert.equal(await color.inputValue(), "#aabbcc");
  assert.equal(await color.evaluate((input) => input === input.ownerDocument.activeElement), true);
});

test(
  "media storage can overlap startup settings edits from another window",
  { timeout: 45_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    await page.goto(
      `http://127.0.0.1:${port}/test/fixtures/startup-scene-editor.html?integrated=1`,
      {
        waitUntil: "commit",
      },
    );
    await page.getByRole("button", { name: "制作动画" }).click();
    const file = page.getByLabel("自选背景图", { exact: true });
    await file.setInputFiles({
      name: "scene.png",
      mimeType: "image/png",
      buffer: Buffer.from("fixture"),
    });
    await page.waitForFunction(
      () => globalThis.startupSceneEditorFixture.mediaRequests.length === 1,
    );
    await page.evaluate(() => globalThis.startupSceneEditorFixture.mediaRequests[0].finish(true));
    await page.getByText("scene.png", { exact: true }).waitFor();
    await page.getByRole("button", { name: "保存动画" }).click();
    await page.waitForFunction(() => globalThis.startupSceneEditorFixture.storedMedia.length === 1);
    // 静音自定义模板（爱弥斯）不显示无效的视频音量选择器；改等外部设置变更完成重读。
    assert.equal(await page.getByRole("combobox", { name: "视频音量" }).count(), 0);
    const readsBeforeExternal = await page.evaluate(
      () => globalThis.startupSceneEditorFixture.settingsReads,
    );
    await page.evaluate(async () => {
      const fixture = globalThis.startupSceneEditorFixture;
      await fixture.applyExternalChange({ type: "preferences", volume: 0.75 });
      await fixture.applyExternalChange({
        type: "saveScene",
        preset: "baili",
        expectedScene: null,
        scene: { accent: "#010203" },
      });
    });
    await page.waitForFunction(
      (previous) => globalThis.startupSceneEditorFixture.settingsReads > previous,
      readsBeforeExternal,
    );
    await page.evaluate(() => globalThis.startupSceneEditorFixture.finishStorage());
    await page.getByRole("status", { name: "" }).waitFor();
    const settings = await page.evaluate(
      () => globalThis.startupSceneEditorFixture.readSettings().desktopStartupAnimation,
    );
    assert.equal(settings.volume, 0.75);
    assert.equal(settings.scenes.baili.accent, "#010203");
    assert.equal(settings.scenes.aemeath.image, "custom");
    assert.equal(settings.scenes.aemeath.imageId, "2cb5d2aa-abe4-4d00-ac81-4117ea543c91");

    const color = page.getByRole("textbox", { name: "线条颜色" });
    await color.fill("#223344");
    await color.press("Enter");
    const remoteScene = { ...settings.scenes.aemeath, accent: "#112233" };
    const newerRemoteScene = { ...remoteScene, accent: "#334455" };
    const externalSave = (expectedScene, scene) =>
      page.evaluate(
        ([expectedScene, scene]) =>
          globalThis.startupSceneEditorFixture.applyExternalChange({
            type: "saveScene",
            preset: "aemeath",
            scene,
            expectedScene,
          }),
        [expectedScene, scene],
      );
    await externalSave(settings.scenes.aemeath, remoteScene);
    await page.getByRole("button", { name: "保存动画" }).click();
    await page.getByRole("alert").filter({ hasText: "此场景已在另一个窗口中修改" }).waitFor();
    assert.equal(await color.inputValue(), "#223344");
    const persistedAccent = () =>
      page.evaluate(
        () =>
          globalThis.startupSceneEditorFixture.readSettings().desktopStartupAnimation.scenes.aemeath
            .accent,
      );
    assert.equal(await persistedAccent(), "#112233");
    await externalSave(remoteScene, newerRemoteScene);
    const replace = page.getByRole("button", { name: "以草稿替换已保存版本" });
    await replace.click();
    await page.waitForFunction(
      () =>
        globalThis.startupSceneEditorFixture.lastResult?.status === "conflict" &&
        globalThis.startupSceneEditorFixture.lastResult.currentScene.accent === "#334455",
    );
    assert.equal(await persistedAccent(), "#334455");
    assert.equal(await color.inputValue(), "#223344");
    await replace.click();
    await page.getByRole("status", { name: "" }).waitFor();
    assert.equal(await persistedAccent(), "#223344");
  },
);
