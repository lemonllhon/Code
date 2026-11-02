import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { _electron } from "playwright-core";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "custom wallpaper remains decoded and visible during thought strength interaction",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const provided = process.env.LCODE_TEST_WALLPAPER_AVIF;
    const avif = provided
      ? await readFile(provided)
      : await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#b04820" } })
          .avif({ bitdepth: 10, effort: 0 })
          .toBuffer();
    const native = process.platform === "win32";
    const taskDir = native ? await mkdtemp(join(tmpdir(), "wallpaper-thought-")) : null;
    let electron;
    if (taskDir) {
      t.after(async () => {
        try {
          await electron?.close();
        } finally {
          const target = relative(tmpdir(), taskDir);
          assert.ok(target.startsWith("wallpaper-thought-") && !target.includes(".."));
          await rm(taskDir, { recursive: true, force: true });
        }
      });
      const host = join(taskDir, "host.cjs");
      await writeFile(
        host,
        `const { app, BrowserWindow } = require('electron');
const option = name => process.argv.find(arg => arg.startsWith(name + '=')).slice(name.length + 1);
app.setPath('userData', option('--wallpaper-data'));
let window;
app.whenReady().then(() => {
  window = new BrowserWindow({
    width: 1280, height: 900, frame: false, show: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, offscreen: true,
    },
  });
  window.loadURL(option('--wallpaper-url'));
});`,
      );
      electron = await _electron.launch({
        executablePath: createRequire(import.meta.url)("electron"),
        args: [
          host,
          `--wallpaper-data=${taskDir}`,
          `--wallpaper-url=http://127.0.0.1:${port}/test/fixtures/wallpaper-thought-interaction.html`,
        ],
      });
    }
    for (const width of [1280, 390])
      for (const dark of [false, true]) {
        await t.test(`${width}px ${dark ? "dark" : "light"}`, async () => {
          const page = native ? await electron.firstWindow() : await browser.newPage();
          let session;
          await page.setViewportSize({ width, height: 820 });
          await page.emulateMedia({ reducedMotion: "no-preference" });
          page.setDefaultTimeout(10_000);
          await page.addInitScript(() => {
            window.__wallpaperMetrics = { created: 0, revoked: 0, mutations: [] };
            const create = URL.createObjectURL.bind(URL),
              revoke = URL.revokeObjectURL.bind(URL);
            URL.createObjectURL = (blob) => {
              window.__wallpaperMetrics.created++;
              return create(blob);
            };
            URL.revokeObjectURL = (url) => {
              window.__wallpaperMetrics.revoked++;
              revoke(url);
            };
          });
          try {
            await page.goto(
              `http://127.0.0.1:${port}/test/fixtures/wallpaper-thought-interaction.html${dark ? "?dark" : ""}`,
            );
            await page.locator('[data-wallpaper-active="true"]').waitFor();
            // 同一 Electron 窗口会先恢复上组 AVIF；等初始 32px 夹具完成换图后再操作。
            await page.waitForFunction(() => {
              const images = document.querySelectorAll('[data-testid="wallpaper-image"]');
              return images.length === 1 && images[0].naturalWidth === 32;
            });
            const previous = await page.getByTestId("wallpaper-image").getAttribute("src");
            assert.equal(
              await page.evaluate(
                (bytes) => window.__wallpaperThought.importAvif(bytes),
                [...avif],
              ),
              true,
            );
            await page.waitForFunction((source) => {
              const image = document.querySelector('[data-testid="wallpaper-image"]');
              return (
                image &&
                image.getAttribute("src") !== source &&
                image.complete &&
                image.naturalWidth > 0
              );
            }, previous);
            await page.locator('[data-wallpaper-active="true"]').waitFor();
            const baseline = await sharp(
              await page.screenshot({ clip: { x: 64, y: 64, width: 1, height: 1 } }),
            )
              .removeAlpha()
              .raw()
              .toBuffer();
            if (!provided)
              assert.ok(
                baseline.every((value, index) => Math.abs(value - [176, 72, 32][index]) <= 3),
                `baseline must paint the real AVIF: ${[...baseline]}`,
              );
            const themePixel = await page.evaluate(() => {
              const probe = document.createElement("div");
              probe.className = "bg-background";
              document.body.append(probe);
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const context = canvas.getContext("2d");
              context.fillStyle = getComputedStyle(probe).backgroundColor;
              context.fillRect(0, 0, 1, 1);
              probe.remove();
              return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
            });
            const image = await page.getByTestId("wallpaper-image").elementHandle();
            assert.notEqual(
              await page
                .getByTestId("workspace-wallpaper")
                .evaluate((element) => getComputedStyle(element).transform),
              "none",
              "visible wallpaper needs an independent compositing boundary",
            );
            const initial = await page.evaluate(() => {
              const shell = document.querySelector("[data-workspace-shell]");
              new MutationObserver((rows) =>
                window.__wallpaperMetrics.mutations.push(...rows.map((row) => row.oldValue)),
              ).observe(shell, {
                attributes: true,
                attributeFilter: ["data-wallpaper-active"],
                attributeOldValue: true,
              });
              return {
                ...window.__wallpaperMetrics,
                source: document
                  .querySelector('[data-testid="wallpaper-image"]')
                  .getAttribute("src"),
              };
            });
            const samples = [];
            session = await page.context().newCDPSession(page);
            session.on("Page.screencastFrame", (frame) => {
              const sample = sharp(Buffer.from(frame.data, "base64"))
                .extract({ left: 64, top: 64, width: 1, height: 1 })
                .removeAlpha()
                .raw()
                .toBuffer();
              samples.push(sample);
              // 解码后再 ACK，利用 CDP 背压只保留少量原始帧，不累积用户原图的全屏副本。
              void sample
                .finally(() =>
                  session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }),
                )
                .catch(() => {});
            });
            await session.send("Page.startScreencast", {
              format: "png",
              maxWidth: width,
              maxHeight: 820,
              everyNthFrame: 6,
            });
            for (let cycle = 0; cycle < 3; cycle++) {
              await page.getByTestId("chat-thought-level-select-trigger").click();
              const panel = page.getByTestId("chat-thought-level-slider-panel");
              const slider = panel.getByRole("slider");
              await slider.focus();
              await slider.press("Home");
              if (cycle === 1) {
                await panel.evaluate((element) =>
                  Promise.all(element.getAnimations().map((animation) => animation.finished)),
                );
                const track = await page.locator(".thought-level-track").boundingBox();
                assert.ok(track);
                await page.mouse.move(track.x, track.y + track.height / 2);
                await page.mouse.down();
                await page.mouse.move(track.x + track.width, track.y + track.height / 2, {
                  steps: 12,
                });
                await page.mouse.up();
              } else {
                for (let i = 0; i < 4; i++) await slider.press("ArrowRight");
              }
              await page
                .getByTestId("selected-thought")
                .getByText("max", { exact: true })
                .waitFor();
              assert.equal(
                await page
                  .locator(".thought-level-brain")
                  .evaluate((element) => element.namespaceURI),
                "http://www.w3.org/1999/xhtml",
              );
              assert.equal(
                await page
                  .locator(".thought-level-brain")
                  .evaluate((element) => getComputedStyle(element).animationName),
                "thought-level-brain-pulse",
                "every theme and viewport must exercise the active highest-level animation",
              );
              await page.evaluate(
                () =>
                  new Promise((resolve) => {
                    const end = performance.now() + 4200;
                    const frame = () =>
                      performance.now() < end ? requestAnimationFrame(frame) : resolve();
                    requestAnimationFrame(frame);
                  }),
              );
              await page.keyboard.press("Escape");
            }
            assert.equal(await image.evaluate((element) => element.isConnected), true);
            assert.equal(
              await page.getByTestId("wallpaper-image").getAttribute("src"),
              initial.source,
            );
            const after = await page.evaluate(() => window.__wallpaperMetrics);
            assert.equal(
              after.created,
              initial.created,
              "option changes must not recreate the wallpaper URL",
            );
            assert.equal(
              after.revoked,
              initial.revoked,
              "option changes must not revoke the active wallpaper URL",
            );
            assert.deepEqual(
              after.mutations,
              [],
              "background activation cannot toggle during unrelated interaction",
            );
            await session.send("Page.stopScreencast");
            assert.ok(
              samples.length > 10,
              `must observe real painted frames, received ${samples.length}`,
            );
            const pixels = await Promise.all(samples);
            const colors = [...new Set(pixels.map((pixel) => [...pixel].join(",")))];
            t.diagnostic(
              `${width}px ${dark ? "dark" : "light"}: ${pixels.length} painted frames; wallpaper colors ${colors.join(" | ")}`,
            );
            for (const pixel of pixels) {
              if (!provided)
                assert.ok(
                  pixel.every((value, index) => Math.abs(value - [176, 72, 32][index]) <= 3),
                  `wallpaper pixel changed: ${[...pixel]}`,
                );
              else
                assert.ok(
                  !pixel.every((value, index) => Math.abs(value - themePixel[index]) <= 3),
                  `wallpaper disappeared into theme fill: ${[...pixel]}`,
                );
            }
            await page.getByTestId("chat-thought-level-select-trigger").click();
            await page.emulateMedia({ reducedMotion: "reduce" });
            assert.equal(
              await page
                .locator(".thought-level-brain")
                .evaluate((element) => getComputedStyle(element).animationName),
              "none",
            );
            await page.keyboard.press("Escape");
            await page.evaluate(() => window.__wallpaperThought.visible(false));
            await page.getByTestId("wallpaper-image").waitFor({ state: "detached" });
            assert.equal(
              await page
                .getByTestId("workspace-wallpaper")
                .evaluate((element) => getComputedStyle(element).transform),
              "none",
            );
            assert.ok(
              (await page.evaluate(() => window.__wallpaperMetrics.revoked)) > initial.revoked,
            );
          } finally {
            if (session) {
              await session.send("Page.stopScreencast").catch(() => {});
              await session.detach().catch(() => {});
            }
            if (!native) await page.close();
          }
        });
      }
  },
);
