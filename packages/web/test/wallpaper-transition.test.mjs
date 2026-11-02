import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function openPage(browser, port, options = {}) {
  const page = await browser.newPage({
    viewport: { width: options.width ?? 1280, height: 820 },
    reducedMotion: options.reduced ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(10_000);
  await page.addInitScript(() => {
    window.wallpaperUrls = new Set();
    window.wallpaperReads = 0;
    window.decodeQueue = [];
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
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      if (window.holdDecode && this.dataset.testid === "wallpaper-image")
        return new Promise((resolve, reject) => {
          window.decodeQueue.push({
            resolve: () => decode.call(this).then(resolve, reject),
            reject,
          });
        });
      return decode.call(this);
    };
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === "lcode-local-appearance") window.wallpaperReads++;
      return open.call(this, name, ...args);
    };
  });
  await page.goto(
    `http://127.0.0.1:${port}/test/fixtures/wallpaper-transition.html?${options.dark ? "dark&" : ""}${options.web ? "web" : ""}`,
  );
  await page.waitForFunction(() => Boolean(window.__wallpaperTransition));
  await page.evaluate(() => window.__wallpaperTransition.ready);
  if (!options.web) await page.locator('[data-wallpaper-active="true"]').waitFor();
  return page;
}

async function select(page, index) {
  await page.evaluate((index) => {
    const state = window.__wallpaperTransition.store.getState();
    return state.selectImage(state.record.images[index].id);
  }, index);
}

async function finish(page) {
  await page.waitForFunction(
    () => document.querySelector('[data-wallpaper-entering="true"]')?.getAnimations().length > 0,
  );
  await page.evaluate(() => {
    for (const animation of document
      .querySelector('[data-wallpaper-entering="true"]')
      .getAnimations())
      animation.play();
  });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="wallpaper-image"]').length === 1,
  );
}

async function motion(page, reducedMotion) {
  await page.evaluate(() => {
    window.motionChanged = new Promise((resolve) => {
      matchMedia("(prefers-reduced-motion: reduce)").addEventListener(
        "change",
        () => requestAnimationFrame(resolve),
        { once: true },
      );
    });
  });
  await page.emulateMedia({ reducedMotion });
  await page.evaluate(() => window.motionChanged);
}

test(
  "wallpaper replacement keeps a decoded base and fades only the latest image",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390])
      for (const dark of [false, true]) {
        await t.test(
          `${width}px ${dark ? "dark" : "light"}: continuous painted transition`,
          async () => {
            const page = await openPage(browser, port, { width, dark });
            try {
              await page.evaluate(() => {
                window.oldWallpaper = document.querySelector('[data-testid="wallpaper-image"]');
                window.activationChanges = [];
                window.gaps = [];
                const shell = document.querySelector("[data-wallpaper-active]");
                new MutationObserver((records) =>
                  window.activationChanges.push(...records.map((record) => record.oldValue)),
                ).observe(shell, {
                  attributes: true,
                  attributeOldValue: true,
                  attributeFilter: ["data-wallpaper-active"],
                });
                window.monitor = true;
                const frame = () => {
                  if (!window.monitor) return;
                  const images = [...document.querySelectorAll('[data-testid="wallpaper-image"]')];
                  if (
                    !shell.hasAttribute("data-wallpaper-active") ||
                    !images.some(
                      (image) =>
                        image.complete &&
                        image.naturalWidth > 0 &&
                        getComputedStyle(image.parentElement).opacity === "1",
                    )
                  )
                    window.gaps.push(performance.now());
                  requestAnimationFrame(frame);
                };
                requestAnimationFrame(frame);
                return window.__wallpaperTransition.store
                  .getState()
                  .updateSlideshow({ enabled: true });
              });
              if (width !== 1280 || dark)
                await page.evaluate(() => {
                  const state = window.__wallpaperTransition.store.getState();
                  return state.advanceSlideshow(state.currentImageId, state.playbackRevision);
                });
              // 第一组等待真实 5 秒计时，其余组直接走同一 store admission。
              await page.waitForFunction(
                () => document.querySelectorAll('[data-testid="wallpaper-image"]').length === 2,
              );
              await page.waitForFunction(
                () =>
                  document.querySelector('[data-wallpaper-entering="true"]')?.getAnimations()
                    .length > 0,
              );
              const targetSource = await page
                .getByTestId("wallpaper-image")
                .last()
                .getAttribute("src");
              await page.evaluate(() => {
                const animation = document
                  .querySelector('[data-wallpaper-entering="true"]')
                  .getAnimations()[0];
                animation.pause();
                animation.currentTime = 300;
              });
              const pixel = await sharp(
                await page.screenshot({ clip: { x: 64, y: 64, width: 1, height: 1 } }),
              )
                .removeAlpha()
                .raw()
                .toBuffer();
              assert.ok(
                pixel.every((value, index) => Math.abs(value - [128, 0, 128][index]) <= 3),
                `crossfade must paint a mixed color: ${[...pixel]}`,
              );
              assert.equal(await page.evaluate(() => window.oldWallpaper.isConnected), true);
              assert.equal(await page.evaluate(() => window.wallpaperUrls.size), 2);
              const directory = fileURLToPath(
                new URL("../../../.lcode/component-quality/wallpaper-transition/", import.meta.url),
              );
              await mkdir(directory, { recursive: true });
              await page.screenshot({
                path: `${directory}/${width}-${dark ? "dark" : "light"}.png`,
              });
              await finish(page);
              assert.equal(
                await page.getByTestId("wallpaper-image").getAttribute("src"),
                targetSource,
                "promotion must reuse the decoded node and URL",
              );
              assert.equal(await page.evaluate(() => window.oldWallpaper.isConnected), false);
              assert.equal(await page.evaluate(() => window.wallpaperUrls.size), 1);
              assert.deepEqual(
                await page.evaluate(() => {
                  window.monitor = false;
                  return window.gaps;
                }),
                [],
              );
              assert.deepEqual(await page.evaluate(() => window.activationChanges), []);
            } finally {
              await page.close();
            }
          },
        );
      }
    await t.test(
      "slow, failed and superseded decode cannot clear or replace the retained wallpaper",
      async () => {
        const page = await openPage(browser, port);
        try {
          const original = await page.getByTestId("wallpaper-image").getAttribute("src");
          await page.evaluate(() => {
            window.holdDecode = true;
          });
          await select(page, 1);
          await page.waitForFunction(() => window.decodeQueue.length === 1);
          assert.equal(
            await page.getByTestId("wallpaper-image").first().getAttribute("src"),
            original,
          );
          assert.equal(
            await page
              .locator('[data-wallpaper-entering="true"]')
              .evaluate((node) => getComputedStyle(node).opacity),
            "0",
          );
          await select(page, 2);
          await page.waitForFunction(() => window.decodeQueue.length === 2);
          assert.equal(await page.evaluate(() => window.wallpaperUrls.size), 2);
          await page.evaluate(() => window.decodeQueue[0].resolve());
          assert.equal(
            await page.getByTestId("wallpaper-image").first().getAttribute("src"),
            original,
          );
          await page.evaluate(() =>
            window.decodeQueue[1].reject(new Error("controlled decode failure")),
          );
          assert.equal(await page.locator('[data-wallpaper-active="true"]').count(), 1);
          assert.equal(
            await page.getByTestId("wallpaper-image").first().getAttribute("src"),
            original,
          );
          await motion(page, "reduce");
          await select(page, 1);
          await page.waitForFunction(() => window.decodeQueue.length === 3);
          await motion(page, "no-preference");
          await page.evaluate(() => window.decodeQueue[2].resolve());
          await finish(page);
          assert.equal(await page.evaluate(() => window.wallpaperUrls.size), 1);
          await page.evaluate(() => window.__wallpaperTransition.visible(false));
          await page.getByTestId("wallpaper-image").waitFor({ state: "detached" });
          assert.equal(await page.evaluate(() => window.wallpaperUrls.size), 0);
        } finally {
          await page.close();
        }
      },
    );
    await t.test(
      "reduced motion settles immediately and cancellation releases every URL",
      async () => {
        const page = await openPage(browser, port, { reduced: true });
        try {
          const original = await page.getByTestId("wallpaper-image").getAttribute("src");
          await select(page, 1);
          await page.waitForFunction(
            (original) =>
              window.wallpaperUrls.size === 1 &&
              document.querySelector('[data-testid="wallpaper-image"]')?.complete &&
              document.querySelector('[data-testid="wallpaper-image"]')?.getAttribute("src") !==
                original,
            original,
          );
          assert.equal(
            await page.evaluate(
              () =>
                document
                  .querySelector('[data-testid="workspace-wallpaper"]')
                  .getAnimations({ subtree: true }).length,
            ),
            0,
          );
          await motion(page, "no-preference");
          await select(page, 2);
          await page.waitForFunction(
            () =>
              document.querySelector('[data-wallpaper-entering="true"]')?.getAnimations().length >
              0,
          );
          await motion(page, "reduce");
          await page.waitForFunction(() => window.wallpaperUrls.size === 1);
          await motion(page, "no-preference");
          await select(page, 0);
          await page.waitForFunction(() => window.wallpaperUrls.size === 2);
          await page.evaluate(() => window.__wallpaperTransition.visible(false));
          await page.waitForFunction(() => window.wallpaperUrls.size === 0);
          await page.evaluate(() => window.__wallpaperTransition.visible(true));
          await page.locator('[data-wallpaper-active="true"]').waitFor();
          await select(page, 1);
          await page.waitForFunction(() => window.wallpaperUrls.size === 2);
          await page.evaluate(() => window.__wallpaperTransition.store.getState().select("none"));
          await page.waitForFunction(() => window.wallpaperUrls.size === 0);
          assert.equal(await page.locator('[data-wallpaper-active="true"]').count(), 0);
        } finally {
          await page.close();
        }
        const web = await openPage(browser, port, { web: true, width: 390 });
        try {
          assert.equal(await web.evaluate(() => window.wallpaperReads), 0);
          assert.equal(await web.evaluate(() => window.wallpaperUrls.size), 0);
          assert.equal(await web.getByTestId("workspace-wallpaper").count(), 0);
        } finally {
          await web.close();
        }
      },
    );
    await t.test(
      "contain margins settle smoothly and GIF keeps its original animation",
      async () => {
        const page = await openPage(browser, port);
        const pixel = async () => [
          ...(await sharp(await page.screenshot({ clip: { x: 640, y: 64, width: 1, height: 1 } }))
            .removeAlpha()
            .raw()
            .toBuffer()),
        ];
        try {
          await page.evaluate(() =>
            window.__wallpaperTransition.store.getState().updateAppearance({ fill: "contain" }),
          );
          const wide = await sharp({
            create: { width: 128, height: 16, channels: 3, background: "#00ff00" },
          })
            .png()
            .toBuffer();
          await page.evaluate(
            (bytes) =>
              window.__wallpaperTransition.store
                .getState()
                .importImage(new Blob([new Uint8Array(bytes)], { type: "image/png" })),
            [...wide],
          );
          await page.waitForFunction(
            () =>
              document.querySelector('[data-wallpaper-entering="true"]')?.getAnimations().length >
              0,
          );
          await page.evaluate(() => {
            const animation = document
              .querySelector('[data-wallpaper-entering="true"]')
              .getAnimations()[0];
            animation.pause();
            animation.currentTime = 599;
          });
          const before = await pixel();
          await finish(page);
          const after = await pixel();
          assert.ok(
            before.every((value, index) => Math.abs(value - after[index]) <= 2),
            `contain margin must not jump when the old image is removed: ${before} -> ${after}`,
          );
          await page.evaluate(() =>
            window.__wallpaperTransition.store.getState().updateAppearance({ fill: "cover" }),
          );
          const gif = Buffer.from(
            "47494638396101000100800000ff00000000ff" +
              "21ff0b4e45545343415045322e300301000000" +
              "21f904040f0000002c0000000001000100000202440100" +
              "21f904040f0000002c00000000010001000002024c01003b",
            "hex",
          );
          await page.evaluate(
            (bytes) =>
              window.__wallpaperTransition.store
                .getState()
                .importImage(new Blob([new Uint8Array(bytes)], { type: "image/gif" })),
            [...gif],
          );
          await finish(page);
          const original = await page.evaluate(async () => [
            ...new Uint8Array(
              await (
                await fetch(document.querySelector('[data-testid="wallpaper-image"]').src)
              ).arrayBuffer(),
            ),
          ]);
          assert.deepEqual(original, [...gif], "transition must preserve the original GIF bytes");
          const first = await pixel();
          let changed = false;
          for (let frame = 0; frame < 20 && !changed; frame++) {
            const next = await pixel();
            changed = first.some((value, index) => Math.abs(value - next[index]) > 100);
          }
          assert.equal(changed, true, "the promoted GIF must continue painting different frames");
        } finally {
          await page.close();
        }
      },
    );
  },
);
