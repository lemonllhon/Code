import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startPetWindowFixture } from "./desktop-pet-window-fixture.mjs";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

test("五种宠物显示位置、无占位、实时切换与刷新恢复", { timeout: 180000 }, async (t) => {
  const { app, page } = await startPetWindowFixture(t, { showPetSettings: true });
  const picker = page.getByTestId("pet-display-mode");
  await picker.waitFor();
  const event = app.waitForEvent("window", {
    predicate: (target) =>
      target.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
  });
  await page.evaluate(async () => {
    await window.lcode.petLibraryCommand({ action: "install", id: "codex-pets:mochi" });
    await window.lcode.petLibraryCommand({ action: "select", id: "codex-pets:mochi" });
  });
  const pet = await event;
  await pet.getByTestId("desktop-pet-surface").waitFor();
  const petNative = await app.browserWindow(pet);
  let chat;
  async function select(label) {
    await picker.click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await page.waitForFunction(
      (label) =>
        document.querySelector('[data-testid="pet-display-mode"]')?.textContent.includes(label),
      label,
    );
  }
  async function visible(surface, present) {
    await surface.waitForFunction(
      (present) => Boolean(document.querySelector('[data-testid="pet-runway"]')) === present,
      present,
    );
  }
  async function desktop(present) {
    await pet.getByTestId("desktop-pet-surface").waitFor({ state: present ? "visible" : "hidden" });
    await petNative.evaluate(
      (win, expected) =>
        new Promise((resolve) => {
          if (win.isVisible() === expected) resolve();
          else win.once(expected ? "show" : "hide", resolve);
        }),
      present,
    );
    assert.equal(await petNative.evaluate((win) => win.isVisible()), present);
  }
  for (const [label, main, quick, desk] of [
    ["关闭", false, false, false],
    ["仅会话", true, false, false],
    ["仅快捷对话", false, true, false],
    ["仅桌面", false, false, true],
    ["全部", true, true, true],
  ]) {
    t.diagnostic(`显示位置：${label}`);
    await select(label);
    await visible(page, main);
    await desktop(desk);
    if (!main)
      assert.ok(
        (await page.getByTestId("conversation-pet-bar").boundingBox()).height < 80,
        "不应预留宠物高度",
      );
    const next = chat
      ? null
      : app.waitForEvent("window", {
          predicate: (target) =>
            target.evaluate(() => window.name.startsWith("lcode-quick-")).catch(() => false),
        });
    if (main) {
      await page.getByTestId("pet-companion").hover({ force: true });
      await page.getByTestId("pet-companion").click();
    } else await page.getByTestId("quick-conversation-open").click();
    chat ??= await next;
    await chat.getByTestId("v4-composer-input").waitFor();
    await visible(chat, quick);
    await visible(page, label === "全部" ? false : main);
    await desktop(label === "全部" ? false : desk);
    if (label === "全部") {
      await chat.getByTestId("v4-composer-input").fill("切换显示位置保留草稿");
      await chat.evaluate(() => {
        globalThis.petModeEditor = document.querySelector('[data-testid="v4-composer-input"]');
      });
      await select("关闭");
      await visible(chat, false);
      await desktop(false);
      assert.equal(
        await chat.evaluate(
          () =>
            globalThis.petModeEditor ===
            document.querySelector('[data-testid="v4-composer-input"]'),
        ),
        true,
      );
      assert.equal(await chat.getByTestId("v4-composer-input").innerText(), "切换显示位置保留草稿");
    }
    await chat.getByTestId("quick-conversation-hide").evaluate((button) => button.click());
    await page.getByTestId("v4-composer-input").waitFor();
  }
  assert.equal(
    (await page.evaluate(() => window.lcode.petLibraryCommand({ action: "list" }))).activeId,
    "codex-pets:mochi",
  );
  const closing = Promise.all([pet.waitForEvent("close"), chat.waitForEvent("close")]);
  await page.reload();
  await closing;
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="pet-display-mode"]')?.textContent.includes("关闭"),
  );
  await visible(page, false);
  assert.equal(
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),
    1,
    "关闭模式刷新不得创建宠物窗口",
  );
  const settingsUrl = new URL(page.url());
  settingsUrl.searchParams.delete("petDisplaySettings");
  settingsUrl.searchParams.set("petSettings", "");
  await app.evaluate(() => globalThis.owner.setBounds({ width: 390, height: 800 }));
  await page.goto(settingsUrl.href);
  await page.getByTestId("pet-settings").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir(join(desktopRoot, ".e2e-artifacts"), { recursive: true });
  await page
    .getByTestId("pet-settings")
    .screenshot({ path: join(desktopRoot, ".e2e-artifacts/pet-display-settings-mobile.png") });
});
