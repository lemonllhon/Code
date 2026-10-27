import assert from "node:assert/strict";
import test from "node:test";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { startPetWindowFixture } from "./desktop-pet-window-fixture.mjs";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";
import {
  assertDesktopPetRest,
  assertPetMenu,
  assertPetRunway,
  assertPetRunwayTaskStates,
  assertQuickPetExclusive,
  assertPetDismissalPreserved,
} from "./desktop-pet-interaction-cases.mjs";
const require = createRequire(import.meta.url);

test("透明宠物复用 owner，拖动/点击/drop 分离并随任务动画", { timeout: 180000 }, async (t) => {
  const { app, page, directory } = await startPetWindowFixture(t);
  page.setDefaultTimeout(15000);
  const errors = [];
  app.on("window", (target) => target.on("pageerror", (error) => errors.push(error.message)));
  const editor = page.getByTestId("v4-composer-input");
  await editor.fill("独立宠物保留同一草稿");
  await editor.evaluate((node) => {
    globalThis.petEditor = node;
  });
  const petEvent = app.waitForEvent("window", {
    predicate: (target) =>
      target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
  });
  await page.evaluate(async () => {
    await window.lcode.petLibraryCommand({ action: "install", id: "codex-pets:mochi" });
    await window.lcode.petLibraryCommand({ action: "select", id: "codex-pets:mochi" });
  });
  let pet = await petEvent;
  pet.setDefaultTimeout(15000);
  await pet.getByTestId("desktop-pet-surface").waitFor();
  await pet.locator('[data-media="ready"]').waitFor();
  assert.equal(await page.evaluate(() => document.hasFocus()), true, "自动显示不能抢焦点");
  await assertPetRunway(page);
  await assertPetRunwayTaskStates(page, page);
  await assertDesktopPetRest(page, pet);
  // 进入新草稿不能继承上一会话 running，另一会话的快照则独立决定动作。
  for (const [sessionId, phase, expected] of [
    [null, "running", "idle"],
    ["another-session", "completedSuccess", "ready"],
    ["existing-session", "running", "running"],
  ]) {
    // 原目标 token 随会话切换被销毁，断言新目标窗口，不能操作已关闭的旧 page。
    const nextPetEvent = app.waitForEvent("window", {
      predicate: (target) =>
        target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
    });
    await page.evaluate(
      ([sessionId, phase]) => {
        globalThis.__sendFixture.selectSession(sessionId);
        globalThis.__sendFixture.activity(phase);
      },
      [sessionId, phase],
    );
    await page.waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="pet-companion"]')?.dataset.status === expected,
      expected,
    );
    pet = await nextPetEvent;
    pet.setDefaultTimeout(15000);
    await pet.waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="desktop-pet-body"]')?.dataset.status === expected,
      expected,
    );
  }
  const petId = await pet.evaluate(() => window.name.slice("lcode-pet-".length));
  const native = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((win) => win !== globalThis.owner);
    return {
      bounds: win.getBounds(),
      color: win.getBackgroundColor(),
      top: win.isAlwaysOnTop(),
      resize: win.isResizable(),
      frame: win.webContents.getLastWebPreferences().nodeIntegration,
    };
  });
  assert.equal(native.color, "#000000");
  assert.equal(native.resize, false);
  assert.equal(native.top, true);
  assert.equal(native.frame, false);
  await assertPetMenu(app, pet, page);
  assert.ok(Math.abs(native.bounds.width - 280) <= 1);
  assert.ok(Math.abs(native.bounds.height - 320) <= 1);
  assert.equal(
    await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((win) => win !== globalThis.owner);
      return (await win.webContents.capturePage()).getBitmap()[3];
    }),
    0,
    "原生捕获透明像素，不能仅依赖 screenshot 的 omitBackground",
  );
  const transparent = await pet.screenshot({ omitBackground: true, animations: "disabled" });
  assert.equal(
    await app.evaluate(
      ({ nativeImage }, bytes) => nativeImage.createFromBuffer(Buffer.from(bytes)).getBitmap()[3],
      Array.from(transparent),
    ),
    0,
  );
  assert.equal(
    await pet
      .getByTestId("desktop-pet-body")
      .evaluate((node) => getComputedStyle(node).getPropertyValue("app-region")),
    "no-drag",
  );
  if (process.platform === "win32") {
    await pet.getByTestId("desktop-pet-surface").hover();
    const { mouse, Point, Button, straightTo } = require("@nut-tree-fork/nut-js");
    const pointer = await mouse.getPosition();
    const region = await pet.getByTestId("desktop-pet-body").evaluate((node) => {
      const r = node.getBoundingClientRect();
      return {
        x: r.x + r.width / 2,
        y: r.y + r.height / 2,
        region: getComputedStyle(node).getPropertyValue("app-region"),
      };
    });
    assert.equal(region.region, "no-drag");
    const geometry = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((win) => win !== globalThis.owner);
      win.focus();
      const before = win.getBounds();
      globalThis.petMoved = new Promise((resolve) => {
        const moved = () => {
          const bounds = win.getBounds();
          if (bounds.x !== before.x || bounds.y !== before.y) {
            win.removeListener("move", moved);
            resolve(bounds);
          }
        };
        win.on("move", moved);
      });
      return before;
    });
    try {
      await mouse.setPosition(
        new Point(Math.round(geometry.x + region.x), Math.round(geometry.y + region.y)),
      );
      await mouse.pressButton(Button.LEFT);
      await mouse.move(
        straightTo(
          new Point(Math.round(geometry.x + region.x - 60), Math.round(geometry.y + region.y - 45)),
        ),
      );
      await pet.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="desktop-pet-body"] [data-action]')
            .getAttribute("data-action") === "runningLeft",
      );
      await mouse.releaseButton(Button.LEFT);
    } finally {
      await mouse.releaseButton(Button.LEFT);
      await mouse.setPosition(pointer);
    }
    // SendInput 返回不代表 WM_MOVE 已被 Electron 处理；等待真实原生 move 事件而非立即读旧 bounds。
    const moved = await app.evaluate(() => globalThis.petMoved);
    assert.ok(moved.x !== geometry.x || moved.y !== geometry.y);
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
      2,
      "拖动不创建 chat",
    );
  }
  const chatEvent = app.waitForEvent("window", {
    predicate: (target) =>
      target.evaluate(() => window.name.startsWith("lcode-quick-")).catch(() => false),
  });
  await pet.getByTestId("desktop-pet-body").click();
  const chat = await chatEvent;
  chat.setDefaultTimeout(15000);
  await chat.getByTestId("v4-composer-input").waitFor();
  await assertQuickPetExclusive(app, page, pet, chat);
  await assertPetRunway(chat, true, page);
  await assertPetRunwayTaskStates(page, chat);
  assert.equal(await chat.getByTestId("v4-composer-input").innerText(), "独立宠物保留同一草稿");
  await chat.getByTestId("pet-companion").hover({ force: true });
  await chat.getByTestId("pet-companion").click();
  assert.equal(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    3,
    "重复点击复用 chat",
  );
  await chat.getByTestId("quick-conversation-hide").evaluate((button) => button.click());
  await editor.waitFor();
  await pet.getByTestId("desktop-pet-surface").waitFor();
  await page.getByTestId("pet-companion").waitFor();
  assert.equal(await editor.evaluate((node) => node === globalThis.petEditor), true);
  await assertPetDismissalPreserved(app, page, pet, chat);
  const file = join(directory, "宠物投递.txt");
  await writeFile(file, "pet attachment");
  await pet.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "pet-file";
    document.body.append(input);
  });
  await pet.locator("#pet-file").setInputFiles(file);
  await pet.getByTestId("desktop-pet-body").evaluate((node) => {
    const input = document.getElementById("pet-file");
    const data = new DataTransfer();
    data.items.add(input.files[0]);
    input.remove();
    for (const type of ["dragover", "drop"])
      node.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }),
      );
  });
  await chat.getByText("宠物投递.txt", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 0);
  await chat.getByTestId("v4-composer-send").click();
  await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
  assert.equal(
    await page.evaluate(() => globalThis.__sendFixture.calls[0].options.attachments[0].ref),
    file,
  );
  await chat.getByTestId("quick-conversation-hide").evaluate((button) => button.click());
  await editor.waitFor();
  for (const [phase, pending, expected] of [
    ["running", true, "needsInput"],
    ["error", false, "error"],
    ["completedSuccess", false, "ready"],
    ["running", false, "running"],
    ["completedInterrupted", false, "idle"],
  ]) {
    await page.evaluate(
      ([phase, pending]) => globalThis.__sendFixture.activity(phase, pending),
      [phase, pending],
    );
    await pet.waitForFunction(
      (expected) =>
        document.querySelector('[data-testid="desktop-pet-body"]').getAttribute("data-status") ===
        expected,
      expected,
    );
  }
  await pet.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await pet
      .locator(".pet-market-sprite")
      .evaluate((node) => getComputedStyle(node).animationName),
    "none",
  );
  await pet.getByTestId("desktop-pet-body").press("Escape");
  await pet.getByTestId("desktop-pet-surface").waitFor({ state: "hidden" });
  await page.getByTestId("desktop-pet-toggle").click();
  await pet.getByTestId("desktop-pet-surface").waitFor();
  await app.evaluate(async ({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows())
      if (
        win !== globalThis.owner &&
        (await win.webContents.executeJavaScript("window.name")).startsWith("lcode-pet-")
      ) {
        win.close();
        return;
      }
  });
  await pet.getByTestId("desktop-pet-surface").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => globalThis.__sendFixture.stops), 0);
  await page.getByTestId("desktop-pet-toggle").click();
  await pet.getByTestId("desktop-pet-surface").waitFor();
  const denied = await app.evaluate(async ({ BrowserWindow }, id) => {
    const other = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: globalThis.fixturePreload,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    globalThis.configurePetOwner(other);
    try {
      await other.loadURL("about:blank");
      return await other.webContents.executeJavaScript(
        `window.lcode.controlQuickConversationWindow({id:${JSON.stringify(id)},kind:"pet",action:"hide"}).then(()=>false,()=>true)`,
      );
    } finally {
      other.destroy();
    }
  }, petId);
  assert.equal(denied, true, "其他 owner 不能控制本窗口的 pet");
  await app.evaluate(() => globalThis.owner.hide());
  await pet.getByTestId("desktop-pet-surface").waitFor();
  await page.evaluate(() => globalThis.__sendFixture.activity("running"));
  await pet.waitForFunction(
    () =>
      document.querySelector('[data-testid="desktop-pet-body"]').getAttribute("data-status") ===
      "running",
  );
  assert.equal(
    await page.evaluate(
      async (id) =>
        window.lcode.controlQuickConversationWindow({ id, kind: "invalid", action: "show" }).then(
          () => false,
          () => true,
        ),
      petId,
    ),
    true,
  );
  await mkdir(join(desktopRoot, ".e2e-artifacts"), { recursive: true });
  await pet.screenshot({
    path: join(desktopRoot, ".e2e-artifacts/desktop-pet.png"),
    omitBackground: true,
    animations: "disabled",
  });
  const restoredEvent = app.waitForEvent("window", {
    predicate: (target) =>
      target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
  });
  const petClosed = pet.waitForEvent("close");
  const chatClosed = chat.waitForEvent("close");
  await page.reload();
  await Promise.all([petClosed, chatClosed]);
  const restored = await restoredEvent;
  await restored.getByTestId("desktop-pet-surface").waitFor();
  assert.equal(
    await page.evaluate(
      (id) =>
        window.lcode.controlQuickConversationWindow({ id, kind: "pet", action: "show" }).then(
          () => false,
          () => true,
        ),
      petId,
    ),
    true,
    "旧 token 不得控制 reload 后的 pet",
  );
  const removed = restored.waitForEvent("close");
  await page.evaluate(() =>
    window.lcode.petLibraryCommand({ action: "remove", id: "codex-pets:mochi" }),
  );
  await removed;
  const ownerPetEvent = app.waitForEvent("window", {
    predicate: (target) =>
      target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
  });
  await page.evaluate(async () => {
    await window.lcode.petLibraryCommand({ action: "install", id: "codex-pets:mochi" });
    await window.lcode.petLibraryCommand({ action: "select", id: "codex-pets:mochi" });
  });
  const ownerPet = await ownerPetEvent;
  await ownerPet.getByTestId("desktop-pet-body").waitFor();
  const ownerChatEvent = app.waitForEvent("window", {
    predicate: (target) =>
      target.evaluate(() => window.name.startsWith("lcode-quick-")).catch(() => false),
  });
  await ownerPet.getByTestId("desktop-pet-body").click();
  const ownerChat = await ownerChatEvent;
  await ownerChat.getByTestId("v4-composer-input").waitFor();
  const closed = Promise.all([ownerPet.waitForEvent("close"), ownerChat.waitForEvent("close")]);
  await app.evaluate(() => globalThis.owner.destroy());
  await closed;
  assert.deepEqual(errors, []);
});
