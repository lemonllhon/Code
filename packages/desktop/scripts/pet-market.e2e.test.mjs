import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";
import { startPetWindowFixture } from "./desktop-pet-window-fixture.mjs";
import { assertPetActionFrames } from "./desktop-pet-interaction-cases.mjs";

test(
  "Codex Pets 市场预览、真实磁盘安装、启用、离线恢复与宠物投递",
  { timeout: 180000 },
  async (t) => {
    const { app, page, directory } = await startPetWindowFixture(t, { showPetSettings: true });
    await app.evaluate(({ app, BrowserWindow }) => {
      app.on("web-contents-created", (_event, contents) => {
        const execute = contents.executeJavaScript.bind(contents);
        contents.executeJavaScript = async (script, ...args) => {
          if (!BrowserWindow.fromWebContents(contents)) {
            // 隐藏页的 DOM decode 不能作为解码完成依据；故障注入须覆盖真正的 Chromium 执行路径。
            await execute(
              'HTMLImageElement.prototype.decode = function() { throw Error("DOM image decode unavailable"); }; void 0',
            );
          }
          return execute(script, ...args);
        };
      });
      globalThis.validSpriteBytes = globalThis.spriteBytes;
      globalThis.spriteBytes = Buffer.from(globalThis.spriteBytes);
      globalThis.spriteBytes.fill(0, 32);
    });
    try {
      await assert.rejects(
        page.evaluate(() => window.lcode.loadPetImage({ id: "codex-pets:mochi" })),
      );
    } finally {
      await app.evaluate(() => {
        globalThis.spriteBytes = globalThis.validSpriteBytes;
      });
    }
    const decoded = await page.evaluate(async () => {
      const image = await window.lcode.loadPetImage({ id: "codex-pets:mochi" });
      return { width: image.width, height: image.height };
    });
    assert.deepEqual(decoded, { width: 1536, height: 1872 });
    const errors = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      t.diagnostic(error.stack);
    });
    const editor = page.getByTestId("v4-composer-input");
    await editor.fill("换宠物不清空草稿");
    await page.getByTestId("pet-market-open").click();
    const dialog = page.getByTestId("pet-market-dialog");
    await dialog.getByTestId("pet-library-empty").waitFor();
    await dialog
      .getByTestId("pet-market-codex-pets:mochi")
      .locator('[data-media="ready"]')
      .waitFor();
    await dialog.getByRole("button", { name: "下一页", exact: true }).click();
    await dialog.getByTestId("pet-market-codex-pets:bad").waitFor();
    await dialog.getByTestId("pet-install-codex-pets:bad").click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(
      (await page.evaluate(() => window.lcode.petLibraryCommand({ action: "list" }))).items.length,
      0,
    );
    const search = dialog.getByTestId("pet-market-search");
    await search.fill("mochi");
    await search.press("Enter");
    await dialog.getByRole("button", { name: "预览 Mochi", exact: true }).click();
    const preview = page.getByTestId("pet-market-preview");
    await preview.locator('[data-media="ready"]').first().waitFor();
    const actions = preview.getByTestId("pet-action-preview");
    assert.equal(await actions.count(), 9);
    assert.deepEqual(await actions.evaluateAll((nodes) => nodes.map((node) => node.title)), [
      "待机",
      "右跑",
      "左跑",
      "挥手",
      "跳跃",
      "失败",
      "等待",
      "运行",
      "评审",
    ]);
    await actions.nth(2).hover();
    assert.equal(await actions.nth(2).getAttribute("title"), "左跑");
    await assertPetActionFrames(preview);
    await preview.locator('[data-slot="dialog-close"]').click();
    await dialog.getByTestId("pet-install-codex-pets:mochi").click();
    await dialog.getByTestId("pet-use-codex-pets:mochi").waitFor();
    const events = await app.evaluate(() => globalThis.petMarketEvents);
    assert.ok(events.some((event) => event.message === "[pet-market] install started"));
    assert.ok(events.some((event) => event.message === "[pet-market] install complete"));
    assert.ok(events.some((event) => event.message === "[pet-market] image failed"));
    let library = JSON.parse(await readFile(join(directory, "pets/library.json"), "utf8"));
    assert.equal(library.activeId, null);
    assert.equal(library.items.length, 1);
    const petWindowEvent = app.waitForEvent("window", {
      predicate: (target) =>
        target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
    });
    await dialog.getByTestId("pet-use-codex-pets:mochi").click();
    const petWindow = await petWindowEvent;
    await petWindow.getByTestId("desktop-pet-surface").waitFor();
    await page.waitForFunction(
      async () =>
        (await window.lcode.petLibraryCommand({ action: "list" })).activeId === "codex-pets:mochi",
    );
    await dialog.locator('[data-slot="dialog-close"]').click();
    assert.equal(await editor.innerText(), "换宠物不清空草稿");
    const popupEvent = app.waitForEvent("window");
    await app.evaluate(() => globalThis.wake());
    const popup = await popupEvent;
    popup.setDefaultTimeout(15000);
    await popup.getByTestId("quick-conversation-native").waitFor();
    await page.evaluate(() => globalThis.__sendFixture.activity("running"));
    await popup.waitForFunction(
      () =>
        document.querySelector('[data-testid="pet-companion"]').getAttribute("data-status") ===
        "running",
    );
    await popup.getByTestId("quick-conversation-hide").evaluate((button) => button.click());
    await editor.waitFor();
    const file = join(directory, "给宠物.txt");
    await writeFile(file, "pet drop");
    await petWindow.locator('[data-testid="desktop-pet-surface"]:not([inert])').waitFor();
    await petWindow.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "pet-drop-file";
      document.body.append(input);
    });
    await petWindow.locator("#pet-drop-file").setInputFiles(file);
    const originalEditor = await editor.elementHandle();
    // 会话入口栏已删除；独立桌宠仍沿原附件路径唤起同一 Composer。
    await petWindow.getByTestId("desktop-pet-body").evaluate((node) => {
      const input = document.getElementById("pet-drop-file");
      const data = new DataTransfer();
      data.items.add(input.files[0]);
      input.remove();
      node.dispatchEvent(
        new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }),
      );
      node.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }),
      );
    });
    await popup.getByText("给宠物.txt", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 0);
    assert.equal(await originalEditor.evaluate((node) => node.ownerDocument !== document), true);
    await popup.getByTestId("v4-composer-send").click();
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    assert.equal(
      await page.evaluate(() => globalThis.__sendFixture.calls[0].options.attachments[0].ref),
      file,
    );
    await popup.getByTestId("quick-conversation-hide").evaluate((button) => button.click());
    await editor.waitFor();
    await app.evaluate(() => {
      globalThis.offline = true;
    });
    const restoredPetEvent = app.waitForEvent("window", {
      predicate: (target) =>
        target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
    });
    await page.reload();
    const restoredPet = await restoredPetEvent;
    await restoredPet
      .locator('[data-testid="pet-sprite"][data-media="ready"]')
      .first()
      .waitFor()
      .catch(async (error) => {
        t.diagnostic(
          JSON.stringify({
            library: await page.evaluate(() => window.lcode.petLibraryCommand({ action: "list" })),
            sprites: await restoredPet.locator('[data-testid="pet-sprite"]').evaluateAll((nodes) =>
              nodes.map((node) => ({
                id: node.getAttribute("data-pet-id"),
                media: node.getAttribute("data-media"),
              })),
            ),
          }),
        );
        throw error;
      });
    await page.getByTestId("pet-market-open").click();
    await dialog.getByRole("button", { name: "刷新目录", exact: true }).click();
    await dialog.getByRole("alert").waitFor();
    await dialog.getByTestId("pet-installed-codex-pets:mochi").waitFor();
    await dialog.getByRole("button", { name: "预览 Mochi", exact: true }).click();
    await preview.locator('[data-media="ready"]').first().waitFor();
    await preview.locator('[data-slot="dialog-close"]').click();
    await app.evaluate(() => globalThis.owner.setBounds({ width: 390, height: 800 }));
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await mkdir(join(desktopRoot, ".e2e-artifacts"), { recursive: true });
    await page.screenshot({ path: join(desktopRoot, ".e2e-artifacts/pet-market-mobile.png") });
    await dialog.getByTestId("pet-remove-codex-pets:mochi").click();
    await dialog.getByTestId("pet-library-empty").waitFor();
    assert.equal(
      (await page.evaluate(() => window.lcode.petLibraryCommand({ action: "list" }))).activeId,
      null,
    );
    await dialog.locator('[data-slot="dialog-close"]').click();
    const importedRoot = join(directory, "codex-pets/import-friend");
    await mkdir(importedRoot, { recursive: true });
    const codexManifest = JSON.stringify({
      id: "import-friend",
      displayName: "Codex Friend",
      spritesheetPath: "spritesheet.webp",
      spriteVersionNumber: 1,
    });
    await writeFile(join(importedRoot, "pet.json"), codexManifest);
    await writeFile(
      join(importedRoot, "spritesheet.webp"),
      Buffer.from(await app.evaluate(() => Array.from(globalThis.validSpriteBytes))),
    );
    await app.evaluate(() => globalThis.owner.setBounds({ width: 1100, height: 850 }));
    const settingsUrl = new URL(page.url());
    settingsUrl.searchParams.delete("petDisplaySettings");
    settingsUrl.searchParams.set("petSettings", "");
    await page.goto(settingsUrl.href);
    const settings = page.getByTestId("pet-settings");
    await settings.waitFor();
    const heading = await settings
        .getByRole("heading", { name: "桌面宠物", exact: true })
        .boundingBox(),
      marketButton = await settings.getByTestId("pet-market-open").boundingBox();
    assert.ok(
      Math.abs(heading.y + heading.height / 2 - marketButton.y - marketButton.height / 2) <= 1,
    );
    await settings.getByTestId("codex-pets-open").click();
    const importer = page.getByTestId("codex-pets-dialog");
    await importer.getByTestId("codex-import-codex:import-friend").click();
    await importer.getByRole("button", { name: "已导入", exact: true }).waitFor();
    const importedLibrary = await page.evaluate(() =>
      window.lcode.petLibraryCommand({ action: "list" }),
    );
    assert.equal(importedLibrary.activeId, null);
    assert.equal(importedLibrary.items[0].id, "codex:import-friend");
    assert.equal(await readFile(join(importedRoot, "pet.json"), "utf8"), codexManifest);
    assert.deepEqual(errors, []);
  },
);
