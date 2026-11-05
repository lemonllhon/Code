const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserWindow, session } = require("electron");

// Playwright 会强制页面保持前台；此入口只通过 Main 驱动真实最小化/恢复，不附加页面调试器。
function observeWallpaper() {
  const shell = document.querySelector("[data-workspace-shell]");
  const main = shell.querySelector("main");
  main.style.width = "75%";
  const aside = document.createElement("aside");
  aside.style.cssText = "width:25%;height:100%;flex:none;background:transparent";
  shell.insertBefore(aside, main);
  const metrics = (window.wallpaperVisibility = {
    created: 0,
    revoked: 0,
    decoded: 0,
    changes: [],
  });
  metrics.urls = new Set(
    [...document.querySelectorAll('[data-testid="wallpaper-image"]')].map((image) => image.src),
  );
  metrics.original = document.querySelector('[data-testid="wallpaper-image"]');
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  const decode = HTMLImageElement.prototype.decode;
  URL.createObjectURL = (blob) => {
    metrics.created++;
    const url = create(blob);
    metrics.urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    metrics.revoked++;
    metrics.urls.delete(url);
    revoke(url);
  };
  HTMLImageElement.prototype.decode = function () {
    if (this.dataset.testid === "wallpaper-image") metrics.decoded++;
    return decode.call(this);
  };
  new MutationObserver((rows) => metrics.changes.push(...rows.map((row) => row.oldValue))).observe(
    shell,
    { attributes: true, attributeFilter: ["data-wallpaper-active"], attributeOldValue: true },
  );
  metrics.sample = () => ({
    active: shell.getAttribute("data-wallpaper-active"),
    same: metrics.original === document.querySelector('[data-testid="wallpaper-image"]'),
    created: metrics.created,
    revoked: metrics.revoked,
    decoded: metrics.decoded,
    urls: metrics.urls.size,
    changes: metrics.changes,
    background: getComputedStyle(main).backgroundColor,
  });
}

async function run(config) {
  app.setPath("userData", config.profile);
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: [`${config.origin}/test/fixtures/startup-media/*`] },
    (details, done) => done({ redirectURL: `${config.media}/${details.url.split("/").at(-1)}` }),
  );
  const win = new BrowserWindow({
    title: "Wallpaper visibility regression",
    width: 1280,
    height: 820,
    show: false,
    frame: false,
    backgroundColor: "#00000000",
    ...(process.platform === "win32" ? { backgroundMaterial: "acrylic" } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = async (code) => {
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
      if (await js(code)) return;
      await delay(20);
    }
    throw new Error(
      `Wallpaper condition not reached: ${code}; ${JSON.stringify(await js('({hidden: document.hidden, metrics: window.wallpaperVisibility?.sample(), images: document.querySelectorAll("[data-testid=wallpaper-image]").length, entering: document.querySelector("[data-wallpaper-entering=true]")?.getAnimations().map(animation => ({state:animation.playState,time:animation.currentTime}))})'))}`,
    );
  };
  const pixel = async (fraction) => {
    const image = await win.webContents.capturePage();
    const { width, height } = image.getSize();
    const at = (Math.floor(height / 3) * width + Math.floor(width * fraction)) * 4;
    const raw = image.toBitmap();
    return [raw[at + 2], raw[at + 1], raw[at]];
  };
  try {
    for (const width of [1280, 390])
      for (const dark of [false, true]) {
        win.setSize(width, 820);
        await win.loadURL(
          `${config.origin}/test/fixtures/wallpaper-transition.html?${dark ? "dark" : ""}`,
        );
        win.showInactive();
        await wait("Boolean(window.__wallpaperTransition)");
        await js("window.__wallpaperTransition.ready");
        await wait('document.querySelector("[data-wallpaper-active=true]") !== null');
        await wait(
          'document.querySelectorAll("[data-testid=wallpaper-image]").length === 1 && !document.querySelector("[data-wallpaper-entering=true]")',
        );
        await js(`(${observeWallpaper.toString()})()`);
        const initial = await js("window.wallpaperVisibility.sample()");
        const baseline = await pixel(0.75);
        assert.equal(initial.background, "rgba(0, 0, 0, 0)");
        for (let cycle = 0; cycle < 3; cycle++) {
          win.minimize();
          await wait("document.hidden");
          // 轮询经过事件处理后再读取，让旧实现的卸载/被动 Effect 确实发生。
          await delay(50);
          assert.equal(
            (await js("window.wallpaperVisibility.sample()")).active,
            "true",
            "minimize must retain wallpaper readiness",
          );
          win.restore();
          await wait("!document.hidden");
          const restored = await js("window.wallpaperVisibility.sample()");
          assert.deepEqual(
            restored,
            initial,
            "restore must reuse the image, URL, decode and transparent panel",
          );
          assert.deepEqual(await pixel(0.1), baseline, "sidebar must retain the wallpaper");
          assert.deepEqual(await pixel(0.75), baseline, "conversation must not expose theme fill");
        }
        console.log(`wallpaper restore: ${width}px ${dark ? "dark" : "light"}, 3 cycles`);
      }

    for (const { mime, base64 } of config.images) {
      await js(
        'window.lastImageBeforeImport = document.querySelector("[data-testid=wallpaper-image]")',
      );
      await js(
        `window.__wallpaperTransition.store.getState().importImage(new Blob([Uint8Array.from(atob(${JSON.stringify(base64)}), character => character.charCodeAt(0))], {type: ${JSON.stringify(mime)}}))`,
      );
      await wait(
        'document.querySelector("[data-testid=wallpaper-image]") !== window.lastImageBeforeImport && window.wallpaperVisibility.urls.size === 1 && document.querySelectorAll("[data-testid=wallpaper-image]").length === 1 && !document.querySelector("[data-wallpaper-entering=true]")',
      );
      await js(
        'window.wallpaperVisibility.original = document.querySelector("[data-testid=wallpaper-image]")',
      );
      const before = await js("window.wallpaperVisibility.sample()");
      win.minimize();
      await wait("document.hidden");
      await delay(50);
      assert.deepEqual(await js("window.wallpaperVisibility.sample()"), before);
      win.restore();
      await wait("!document.hidden");
      assert.deepEqual(
        await js("window.wallpaperVisibility.sample()"),
        before,
        `${mime} must reuse the original animated resource`,
      );
      if (mime === "image/gif") {
        const first = await pixel(0.75);
        let changed = false;
        for (let frame = 0; frame < 20 && !changed; frame++) {
          await delay(20);
          changed = (await pixel(0.75)).some(
            (value, index) => Math.abs(value - first[index]) > 100,
          );
        }
        assert.ok(changed, "retained GIF must continue animating after restore");
      }
      console.log(`wallpaper ${mime}: same node and original resource after restore`);
    }

    await js(
      `window.__wallpaperTransition.platform.getBuiltinWallpaperUrl = () => ${JSON.stringify(`${config.media}/baili-wallpaper.mp4`)}; window.__wallpaperTransition.store.getState().select("baili")`,
    );
    await wait('document.querySelector("video")?.currentTime > 0.1');
    await js('window.retainedVideo = document.querySelector("video")');
    win.minimize();
    await wait('document.hidden && document.querySelector("video")?.paused');
    const time = await js("window.retainedVideo.currentTime");
    await delay(200);
    assert.equal(await js("window.retainedVideo.currentTime"), time);
    win.restore();
    await wait('!document.hidden && !document.querySelector("video")?.paused');
    assert.equal(await js('window.retainedVideo === document.querySelector("video")'), true);
    assert.ok(
      await js(`window.retainedVideo.currentTime >= ${time}`),
      "video must resume from its paused position",
    );
    console.log("wallpaper video: retained node, paused clock and resume");

    await js(
      `(async () => { window.__wallpaperTransition.platform.mountAemeathWallpaper = (await import(${JSON.stringify(config.canvasAdapter)})).mountAemeathWallpaper; await window.__wallpaperTransition.store.getState().select("aemeath"); })()`,
    );
    await wait('Number(document.querySelector("canvas")?.dataset.elapsed) > 0.05');
    await js('window.retainedCanvas = document.querySelector("canvas")');
    win.minimize();
    await wait("document.hidden");
    const elapsed = await js("window.retainedCanvas.dataset.elapsed");
    await delay(200);
    assert.equal(await js("window.retainedCanvas.dataset.elapsed"), elapsed);
    win.restore();
    await wait(`Number(document.querySelector("canvas")?.dataset.elapsed) > ${Number(elapsed)}`);
    assert.equal(await js('window.retainedCanvas === document.querySelector("canvas")'), true);
    console.log("wallpaper canvas: retained frame, paused clock and resume");

    await js("window.__wallpaperTransition.visible(false)");
    await wait(
      '!document.querySelector("canvas") && !document.querySelector("[data-wallpaper-active]")',
    );
    console.log("wallpaper hidden workspace: resources released");
  } finally {
    win.destroy();
  }
}

readFile(process.argv.at(-1), "utf8")
  .then((json) => run(JSON.parse(json)))
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
