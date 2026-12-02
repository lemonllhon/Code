import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "compact appearance, choose custom first, unified library and visible-only slideshow",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.setDefaultTimeout(15_000);
    const errors = [];
    await page.addInitScript(() => {
      window.wallpaperUrls = new Set();
      const create = URL.createObjectURL.bind(URL),
        revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        const url = create(blob);
        window.wallpaperUrls.add(url);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        window.wallpaperUrls.delete(url);
        revoke(url);
      };
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/appearance-wallpaper.html`);
    const wallpaper = page.getByTestId("wallpaper-settings");
    await wallpaper.getByRole("combobox", { name: "壁纸选择", exact: true }).waitFor();
    assert.equal(await wallpaper.getByRole("button", { name: "选择图片", exact: true }).count(), 0);
    assert.equal(await wallpaper.getByTestId("wallpaper-appearance-controls").count(), 0);
    assert.equal(await page.locator("#searches").textContent(), "0");
    await wallpaper.getByRole("combobox", { name: "壁纸选择", exact: true }).click();
    const custom = page.getByRole("option", { name: "自选图片", exact: true });
    assert.equal(await custom.getAttribute("data-disabled"), null);
    await custom.click();
    await wallpaper.getByTestId("wallpaper-appearance-controls").waitFor();
    await wallpaper.getByRole("button", { name: "选择图片", exact: true }).click();
    const dialog = page.getByTestId("wallpaper-market");
    await dialog.getByTestId("wallpaper-market-abc123").waitFor();
    await dialog.getByRole("tab", { name: "本地图库", exact: true }).click();
    const pngs = await page.evaluate(() =>
      ["#ff0000", "#0000ff"].map((color) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 16;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 16, 16);
        return canvas.toDataURL().split(",")[1];
      }),
    );
    await dialog.getByLabel("从本地添加", { exact: true }).setInputFiles(
      pngs.map((png, index) => ({
        name: `${index}.png`,
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      })),
    );
    await dialog.getByTestId("wallpaper-library-image").nth(1).waitFor();
    assert.equal(await dialog.getByTestId("wallpaper-library-image").count(), 2);
    await dialog.getByRole("tab", { name: "在线图库", exact: true }).click();
    await dialog.getByTestId("wallpaper-market-abc123").click();
    await dialog.getByText("已下载壁纸：abc123", { exact: true }).waitFor();
    assert.equal(await page.locator("#downloads").textContent(), "1");
    await dialog.getByRole("tab", { name: "本地图库", exact: true }).click();
    await dialog.getByRole("button", { name: "使用图片 0.png", exact: true }).click();
    await dialog.getByRole("tab", { name: "在线图库", exact: true }).click();
    await dialog.getByTestId("wallpaper-market-abc123").click();
    await dialog.getByText("使用中", { exact: true }).waitFor();
    assert.equal(await page.locator("#downloads").textContent(), "1", "已下载图片直接复用");
    await dialog.getByRole("tab", { name: "本地图库", exact: true }).click();
    await dialog.getByRole("button", { name: "使用图片 0.png", exact: true }).click();
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await wallpaper.getByRole("spinbutton", { name: "切换间隔", exact: true }).fill("2");
    await wallpaper.getByRole("spinbutton", { name: "切换间隔", exact: true }).press("Enter");
    await wallpaper.getByRole("alert").filter({ hasText: "5–86400" }).waitFor();
    await wallpaper.getByRole("spinbutton", { name: "切换间隔", exact: true }).fill("5");
    await wallpaper.getByRole("spinbutton", { name: "切换间隔", exact: true }).press("Enter");
    await wallpaper.getByRole("switch", { name: "幻灯片播放", exact: true }).click();
    const first = await page.locator("#saved-image").textContent();
    await page.getByRole("button", { name: "返回项目", exact: true }).click();
    await page.locator('[data-wallpaper-active="true"]').waitFor();
    const image = page.getByTestId("wallpaper-image");
    const source = await image.getAttribute("src");
    await page.clock.install();
    await page.clock.fastForward(5100);
    await page.waitForFunction(
      (first) => document.querySelector("#current-image").textContent !== first,
      first,
    );
    await page.waitForFunction(
      (source) =>
        document.querySelector('[data-testid="wallpaper-image"]')?.getAttribute("src") !== source,
      source,
    );
    await page.locator('[data-wallpaper-active="true"]').waitFor();
    const pixel = await image.evaluate((image) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    });
    assert.deepEqual(pixel.slice(0, 3), [0, 0, 255]);
    assert.equal(
      await page.locator("#saved-image").textContent(),
      first,
      "自动翻页不改持久化手选起点",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reduced = await page.locator("#current-image").textContent();
    await page.clock.fastForward(20000);
    assert.equal(await page.locator("#current-image").textContent(), reduced);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const background = await page.locator("#current-image").textContent();
    await page.clock.fastForward(20000);
    assert.equal(await page.locator("#current-image").textContent(), background);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.getByRole("button", { name: "打开外观设置", exact: true }).click();
    const paused = await page.locator("#current-image").textContent();
    await page.clock.fastForward(20000);
    assert.equal(await page.locator("#current-image").textContent(), paused);
    assert.equal(
      await page.evaluate(() => window.wallpaperUrls.size),
      0,
      "离开项目释放当前图片的对象 URL",
    );
    await page.reload();
    await wallpaper.getByRole("switch", { name: "幻灯片播放", exact: true }).waitFor();
    assert.equal(
      await wallpaper.getByRole("switch", { name: "幻灯片播放", exact: true }).isChecked(),
      true,
    );
    assert.equal(
      await wallpaper.getByRole("spinbutton", { name: "切换间隔", exact: true }).inputValue(),
      "5",
    );
    assert.equal(await page.locator("#current-image").textContent(), first);
    const appearance = page.getByTestId("appearance-settings");
    await appearance.getByRole("button", { name: "代码预览", exact: true }).click();
    await appearance.getByText("浅色预览", { exact: true }).waitFor();
    await appearance.getByText("深色预览", { exact: true }).waitFor();
    await appearance.getByRole("button", { name: "代码预览", exact: true }).click();
    const directory = fileURLToPath(
      new URL("../../../.lcode/component-quality/appearance-wallpaper/", import.meta.url),
    );
    await mkdir(directory, { recursive: true });
    for (const width of [1280, 390])
      for (const theme of ["zai-light", "zai-dark"]) {
        await page.setViewportSize({ width, height: 1000 });
        await appearance.getByRole("combobox", { name: "界面主题", exact: true }).click();
        await page
          .getByRole("option", { name: theme === "zai-dark" ? "暗夜黑" : "草木灰", exact: true })
          .click();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        assert.equal(
          await page
            .locator(
              '[data-testid="appearance-settings"] input[type="range"], [data-testid="appearance-settings"] select',
            )
            .count(),
          0,
        );
        await page.screenshot({
          path: `${directory}/${width}-${theme}.png`,
          fullPage: true,
          animations: "disabled",
        });
      }
    await page.getByRole("combobox", { name: "Language", exact: true }).click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await page.getByRole("button", { name: "Choose image", exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await wallpaper.getByRole("combobox", { name: "Wallpaper selection", exact: true }).click();
    await page.getByRole("option", { name: "Off", exact: true }).click();
    assert.equal(
      await wallpaper.getByRole("button", { name: "Choose image", exact: true }).count(),
      0,
    );
    assert.equal(await wallpaper.getByTestId("wallpaper-slideshow").count(), 0);
    assert.equal(await wallpaper.getByTestId("wallpaper-appearance-controls").count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
    for (const mode of ["web", "offline"]) {
      const other = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await other.addInitScript(() => {
        window.wallpaperReads = 0;
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (name, ...args) {
          if (name === "lcode-local-appearance") window.wallpaperReads++;
          return open.call(this, name, ...args);
        };
      });
      await other.goto(
        `http://127.0.0.1:${port}/test/fixtures/appearance-wallpaper.html?${mode}=1`,
      );
      await other.getByTestId("startup-animation-settings").waitFor();
      if (mode === "web") {
        assert.equal(await other.getByTestId("wallpaper-settings").count(), 0);
        assert.equal(await other.evaluate(() => window.wallpaperReads), 0);
      } else {
        await other.getByRole("combobox", { name: "壁纸选择", exact: true }).click();
        await other.getByRole("option", { name: "自选图片", exact: true }).click();
        await other.getByRole("button", { name: "选择图片", exact: true }).click();
        const picker = other.getByRole("dialog");
        assert.equal(await picker.getByRole("tab").count(), 1);
        await picker.getByRole("button", { name: "从本地添加", exact: true }).waitFor();
        assert.equal(await other.locator("#searches").textContent(), "0");
      }
      await other.close();
    }
  },
);
