import assert from "node:assert/strict";
import test from "node:test";
import { startPetWindowFixture } from "./desktop-pet-window-fixture.mjs";

test("切换项目复用透明宠物和已加载素材，旧目标不能操作", { timeout: 180000 }, async (t) => {
  const { app, page } = await startPetWindowFixture(t);
  async function assertTransparentCorner() {
    const transparent = await app.evaluate(async () => {
      const frame = await globalThis.petWindows[0].webContents.capturePage({
        x: 0,
        y: 0,
        width: 16,
        height: 16,
      });
      const pixels = frame.getBitmap();
      return pixels.length > 0 && pixels.every((byte, index) => index % 4 !== 3 || byte === 0);
    });
    assert.equal(transparent, true, "原生透明留白不能出现灰色底");
  }
  await page.getByTestId("v4-composer-input").waitFor();
  await app.evaluate(() => {
    globalThis.petWindows = [];
    globalThis.petVisibility = [];
    globalThis.owner.webContents.on("did-create-window", (win, details) => {
      if (!details.frameName.startsWith("lcode-pet-")) return;
      globalThis.petWindows.push(win);
      win.on("show", () => globalThis.petVisibility.push("show"));
      win.on("hide", () => globalThis.petVisibility.push("hide"));
    });
  });
  const opened = app.waitForEvent("window", {
    predicate: (child) =>
      child.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
  });
  await page.evaluate(async () => {
    globalThis.__sendFixture.holdPetImage = true;
    await window.lcode.petLibraryCommand({ action: "install", id: "codex-pets:mochi" });
    await window.lcode.petLibraryCommand({ action: "select", id: "codex-pets:mochi" });
  });
  const pet = await opened;
  await page.waitForFunction(() => globalThis.__sendFixture.petImageRequests === 1);
  assert.deepEqual(await app.evaluate(() => globalThis.petVisibility), [], "等待素材时保持隐藏");
  await page.evaluate(() => {
    globalThis.__sendFixture.holdPetImage = false;
    globalThis.__sendFixture.releasePetImage();
  });
  await pet.locator('[data-media="ready"]').evaluate((node) => {
    globalThis.originalSprite = node;
  });
  const surface = pet.locator('[data-testid="desktop-pet-surface"]:not([inert])');
  await surface.waitFor();
  const bounds = await app.evaluate(() => globalThis.petWindows[0].getBounds());
  const petId = await pet.evaluate(() => window.name.slice("lcode-pet-".length));
  const oldTarget = await page.evaluate(() => globalThis.__sendFixture.petTargetId);
  await page.evaluate(() => {
    globalThis.__sendFixture.holdPetTarget = true;
    globalThis.__sendFixture.selectQuickWorkspace("/fixture/second-project");
    globalThis.__sendFixture.activity("running");
  });
  await page.waitForFunction((old) => globalThis.__sendFixture.petTargetId !== old, oldTarget);
  await pet.locator('[data-testid="desktop-pet-surface"][inert]').waitFor();
  assert.equal(await app.evaluate(() => globalThis.petWindows[0].isVisible()), true);
  await assertTransparentCorner();
  assert.equal(
    await page.evaluate(
      ({ id, targetId }) =>
        window.lcode
          .controlQuickConversationWindow({ id, targetId, kind: "pet", action: "move", x: 0, y: 0 })
          .then(
            () => false,
            () => true,
          ),
      { id: petId, targetId: oldTarget },
    ),
    true,
  );
  await page.evaluate(() => {
    globalThis.__sendFixture.holdPetTarget = false;
    globalThis.__sendFixture.releasePetTarget();
  });
  await surface.waitFor();
  for (const path of ["/fixture/origin", "/fixture/second-project"]) {
    const previous = await page.evaluate(() => globalThis.__sendFixture.petTargetId);
    await page.evaluate((path) => globalThis.__sendFixture.selectQuickWorkspace(path), path);
    await page.waitForFunction((old) => globalThis.__sendFixture.petTargetId !== old, previous);
    await surface.waitFor();
  }
  await pet.waitForFunction(
    () => document.querySelector('[data-testid="desktop-pet-body"]')?.dataset.status === "running",
  );
  assert.equal(
    await pet
      .locator('[data-media="ready"]')
      .evaluate((node) => node === globalThis.originalSprite),
    true,
  );
  assert.equal(await page.evaluate(() => globalThis.__sendFixture.petImageRequests), 1);
  assert.deepEqual(
    await app.evaluate(() => [
      globalThis.petWindows.length,
      globalThis.petWindows[0].getBounds(),
      globalThis.petVisibility,
    ]),
    [1, bounds, ["show"]],
  );
  await assertTransparentCorner();
  const chatEvent = app.waitForEvent("window", {
    predicate: (child) =>
      child.evaluate(() => window.name.startsWith("lcode-quick-")).catch(() => false),
  });
  await pet.getByTestId("desktop-pet-body").click();
  const chat = await chatEvent;
  await chat
    .getByTestId("quick-conversation-native")
    .getByText("/fixture/second-project", {
      exact: true,
    })
    .waitFor();
});
