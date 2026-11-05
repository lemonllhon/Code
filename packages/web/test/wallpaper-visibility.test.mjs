import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "background preserves decoded wallpaper and pauses the pending transition",
  { timeout: 60_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(10_000);
    t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/wallpaper-transition.html`);
    await page.locator('[data-wallpaper-active="true"]').waitFor();
    await page.evaluate(() => {
      window.originalWallpaper = document.querySelector('[data-testid="wallpaper-image"]');
      window.originalUrl = window.originalWallpaper.src;
      const state = window.__wallpaperTransition.store.getState();
      return state.selectImage(state.record.images[1].id);
    });
    await page.waitForFunction(
      () => document.querySelector('[data-wallpaper-entering="true"]')?.getAnimations().length > 0,
    );
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(
      () =>
        document.querySelector('[data-wallpaper-entering="true"]')?.getAnimations()[0]
          ?.playState === "paused",
    );
    const paused = await page.evaluate(() => {
      const layer = document.querySelector('[data-wallpaper-entering="true"]');
      window.retainedTransition = layer.getAnimations()[0];
      return window.retainedTransition.currentTime;
    });
    // 等待超过完整淡入周期，确认后台既未重启也未结束这一次过渡。
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => window.retainedTransition.currentTime), paused);
    assert.equal(await page.locator('[data-wallpaper-active="true"]').count(), 1);
    assert.equal(
      await page.evaluate(
        () =>
          window.originalWallpaper.isConnected &&
          window.originalWallpaper.src === window.originalUrl,
      ),
      true,
    );
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => window.retainedTransition.playState === "running");
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="wallpaper-image"]').length === 1,
    );
    assert.equal(await page.locator('[data-wallpaper-active="true"]').count(), 1);

    await page.clock.install();
    await page.evaluate(() =>
      window.__wallpaperTransition.store.getState().updateSlideshow({ enabled: true }),
    );
    await page.clock.runFor(100);
    const current = await page.evaluate(
      () => window.__wallpaperTransition.store.getState().currentImageId,
    );
    await page.clock.runFor(4000);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(20);
    await page.clock.fastForward(20_000);
    assert.equal(
      await page.evaluate(() => window.__wallpaperTransition.store.getState().currentImageId),
      current,
    );
    assert.equal(await page.locator('[data-wallpaper-active="true"]').count(), 1);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(4900);
    assert.equal(
      await page.evaluate(() => window.__wallpaperTransition.store.getState().currentImageId),
      current,
      "restore must wait a full interval instead of catching up",
    );
    await page.clock.runFor(200);
    assert.notEqual(
      await page.evaluate(() => window.__wallpaperTransition.store.getState().currentImageId),
      current,
    );
    await page.evaluate(() => document.documentElement.classList.add("lcode-startup-active"));
    await page.clock.runFor(20);
    assert.equal(
      await page.getByTestId("wallpaper-image").count(),
      0,
      "startup coverage must still release media",
    );
  },
);

test(
  "native Electron minimize/restore retains wallpaper surfaces and pauses media",
  { timeout: 120_000, skip: process.platform !== "win32" },
  async (t) => {
    const { port } = await startWorkflowProgressBrowser(t);
    const directory = await mkdtemp(join(tmpdir(), "wallpaper-visibility-"));
    let child;
    t.after(async () => {
      if (child && child.exitCode === null) {
        child.kill();
        await once(child, "exit");
      }
      const safe = relative(tmpdir(), directory);
      assert.ok(safe.startsWith("wallpaper-visibility-") && !safe.includes(".."));
      await rm(directory, { recursive: true, force: true });
    });
    const origin = `http://127.0.0.1:${port}`;
    const desktop = fileURLToPath(new URL("../../desktop/", import.meta.url)).replaceAll("\\", "/");
    const avif = process.env.LCODE_TEST_WALLPAPER_AVIF
      ? await readFile(process.env.LCODE_TEST_WALLPAPER_AVIF)
      : await sharp({ create: { width: 2560, height: 1440, channels: 3, background: "#b04820" } })
          .avif({ bitdepth: 10, effort: 0 })
          .toBuffer();
    const gif = Buffer.from(
      "47494638396101000100800000ff00000000ff" +
        "21ff0b4e45545343415045322e300301000000" +
        "21f904040f0000002c0000000001000100000202440100" +
        "21f904040f0000002c00000000010001000002024c01003b",
      "hex",
    );
    const options = join(directory, "options.json");
    await writeFile(
      options,
      JSON.stringify({
        profile: join(directory, "profile"),
        origin,
        media: `${origin}/@fs/${desktop}assets/startup-media`,
        canvasAdapter: `${origin}/@fs/${desktop}src/renderer/src/startup/aemeathWallpaper.ts`,
        images: [
          { mime: "image/gif", base64: gif.toString("base64") },
          { mime: "image/avif", base64: avif.toString("base64") },
        ],
      }),
    );
    child = spawn(
      createRequire(import.meta.url)("electron"),
      [fileURLToPath(new URL("./wallpaper-visibility-electron.cjs", import.meta.url)), options],
      {
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const [code] = await once(child, "exit");
    assert.equal(code, 0, output);
    t.diagnostic(output);
  },
);
