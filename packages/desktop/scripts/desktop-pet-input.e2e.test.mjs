import assert from "node:assert/strict";
import test from "node:test";
import { startPetWindowFixture } from "./desktop-pet-window-fixture.mjs";
import { startWindowsNativeMouse } from "./windows-native-mouse-fixture.mjs";

test(
  "原生鼠标穿透桌宠留白，气泡拖动与缩放后仍保持命中边界",
  { timeout: 180000, skip: process.platform !== "win32" },
  async (t) => {
    const { app, page } = await startPetWindowFixture(t);
    try {
      await page.waitForURL(/conversation-send/, { waitUntil: "domcontentloaded" });
    } catch (error) {
      t.diagnostic(
        JSON.stringify({
          url: page.url(),
          windows: app.windows().map((w) => w.url()),
          html: (await page.content()).slice(0, 1000),
        }),
      );
      throw error;
    }
    await page.getByTestId("v4-composer-input").waitFor();
    await app.evaluate(({ BrowserWindow, screen }) => {
      // 原生输入后端在主屏验证，避免测试进程与 Electron 的跨屏 DPI 坐标上下文不同。
      const area = screen.getPrimaryDisplay().workArea;
      globalThis.owner.setBounds({
        x: area.x + 20,
        y: area.y + 20,
        width: Math.min(1100, area.width - 40),
        height: Math.min(850, area.height - 40),
      });
      const original = BrowserWindow.prototype.setShape;
      BrowserWindow.prototype.setShape = function (regions) {
        original.call(this, regions);
        globalThis.petNativeShape = { id: this.id, regions };
        this.emit("pet-input-shape", regions);
      };
    });
    const opened = app.waitForEvent("window", {
      predicate: (w) => w.evaluate(() => window.name.startsWith("lcode-pet-")).catch(() => false),
    });
    await page.evaluate(async () => {
      await window.lcode.petLibraryCommand({ action: "install", id: "codex-pets:mochi" });
      await window.lcode.petLibraryCommand({ action: "select", id: "codex-pets:mochi" });
      globalThis.__sendFixture.activity("running");
    });
    const pet = await opened;
    pet.setDefaultTimeout(15000);
    await pet.locator('[data-testid="pet-sprite"][data-media="ready"]').waitFor();
    await app.evaluate(async ({ BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows().find((w) => w !== globalThis.owner);
      globalThis.petInputWindow = window;
      const under = new BrowserWindow({
        show: false,
        frame: false,
        // 独立的下层测试窗需覆盖其他真实应用的置顶窗，随后把被测桌宠放到它上方。
        alwaysOnTop: true,
        ...screen.getPrimaryDisplay().workArea,
        webPreferences: { contextIsolation: true, nodeIntegration: false },
      });
      globalThis.petUnderlay = under;
      await under.loadURL(
        "data:text/html," +
          encodeURIComponent(
            '<style>body{margin:0}</style><button id="continue" style="width:100vw;height:100vh">继续充值</button><script>globalThis.clicks=[];document.querySelector("button").onclick=e=>globalThis.clicks.push({x:e.clientX,y:e.clientY});document.onmousemove=e=>{globalThis.pointer={x:e.clientX,y:e.clientY}};</script>',
          ),
      );
      under.show();
      window.setAlwaysOnTop(false);
      window.setAlwaysOnTop(true);
      window.showInactive();
      window.moveTop();
    });
    const underlay = app.windows().find((w) => w.url().startsWith("data:text/html"));
    underlay.setDefaultTimeout(15000);
    const mouse = await startWindowsNativeMouse(t);
    const underlayHandle = await app.evaluate(() =>
      globalThis.petUnderlay.getNativeWindowHandle().readBigUInt64LE().toString(),
    );
    async function raisePet() {
      // 下层夹具本身置顶，收到原生点击会被系统提到同层最前；每次恢复被测的上下层关系。
      await app.evaluate(() => {
        const window = globalThis.petInputWindow;
        window.setAlwaysOnTop(false);
        window.setAlwaysOnTop(true);
        window.moveTop();
      });
    }
    await pet.evaluate(() => {
      document.onmousemove = (event) => {
        globalThis.nativePointer = {
          x: event.clientX,
          y: event.clientY,
          screenX: event.screenX,
          screenY: event.screenY,
        };
      };
    });
    async function screenPoint(point) {
      return app.evaluate(({ screen }, point) => {
        const win = globalThis.petInputWindow,
          bounds = win.getContentBounds(),
          zoom = win.webContents.getZoomFactor();
        return screen.dipToScreenPoint({
          x: Math.round(bounds.x + point.x * zoom),
          y: Math.round(bounds.y + point.y * zoom),
        });
      }, point);
    }
    async function clickThrough(point) {
      await raisePet();
      await app.evaluate((_electron, point) => {
        const win = globalThis.petInputWindow,
          scale = win.webContents.getZoomFactor();
        const clear = (regions) =>
          !regions.some(
            (r) =>
              point.x * scale >= r.x &&
              point.x * scale < r.x + r.width &&
              point.y * scale >= r.y &&
              point.y * scale < r.y + r.height,
          );
        if (globalThis.petNativeShape?.id === win.id && clear(globalThis.petNativeShape.regions))
          return;
        return new Promise((resolve) => {
          const ready = (regions) => {
            if (clear(regions)) {
              win.removeListener("pet-input-shape", ready);
              resolve();
            }
          };
          win.on("pet-input-shape", ready);
        });
      }, point);
      const screen = await screenPoint(point);
      const local = await app.evaluate(({ screen }, point) => {
        const bounds = globalThis.petUnderlay.getContentBounds(),
          dip = screen.screenToDipPoint(point);
        return { x: dip.x - bounds.x, y: dip.y - bounds.y };
      }, screen);
      await underlay.evaluate(() => {
        globalThis.pointer = null;
      });
      try {
        await mouse.click(screen, underlayHandle);
        // 只认下方窗口在目标坐标收到的真实点击，排除测试期间用户移动鼠标的干扰。
        await underlay.waitForFunction(
          (local) =>
            globalThis.clicks.some(
              (point) => Math.abs(point.x - local.x) <= 2 && Math.abs(point.y - local.y) <= 2,
            ),
          local,
        );
        await underlay.evaluate(() => {
          globalThis.clicks = [];
        });
        await raisePet();
      } catch (error) {
        t.diagnostic(
          JSON.stringify({
            point,
            screen,
            received: await underlay.evaluate(() => ({
              clicks: globalThis.clicks,
              pointer: globalThis.pointer,
            })),
            native: await app.evaluate(({ screen }) => ({
              bounds: globalThis.petInputWindow.getBounds(),
              underlay: globalThis.petUnderlay.getBounds(),
              zoom: globalThis.petInputWindow.webContents.getZoomFactor(),
              shape: globalThis.petNativeShape,
              cursor: screen.getCursorScreenPoint(),
            })),
            dom: await pet.getByTestId("pet-sprite").boundingBox(),
            petPointer: await pet.evaluate(() => ({
              pointer: globalThis.nativePointer,
              dpr: devicePixelRatio,
              screenX,
              screenY,
              width: innerWidth,
              height: innerHeight,
            })),
          }),
        );
        throw error;
      }
    }
    const sprite = await pet.getByTestId("pet-sprite").boundingBox();
    // 此点位于精灵矩形内的透明顶部，旧的全窗/按钮矩形都会拦截它。
    await clickThrough({ x: sprite.x + sprite.width / 2, y: sprite.y + 2 });
    await clickThrough({ x: 3, y: sprite.y + sprite.height / 2 });
    const bubble = pet.getByTestId("desktop-pet-bubble");
    const before = await app.evaluate(() => globalThis.petInputWindow.getBounds());
    const bubbleBox = await bubble.boundingBox();
    const from = await screenPoint({ x: bubbleBox.x + bubbleBox.width / 2, y: bubbleBox.y + 12 });
    await app.evaluate(() => {
      const win = globalThis.petInputWindow,
        before = win.getBounds();
      globalThis.petInputMoved = new Promise((resolve) => {
        const onMove = () => {
          const next = win.getBounds();
          if (next.x !== before.x || next.y !== before.y) {
            win.removeListener("move", onMove);
            resolve(next);
          }
        };
        win.on("move", onMove);
      });
    });
    try {
      const expected = await app.evaluate(() => ({
        window: globalThis.petInputWindow.getNativeWindowHandle().readBigUInt64LE().toString(),
      }));
      await mouse.press(from, expected.window);
      await pet.waitForFunction(() =>
        document.querySelector('[data-testid="desktop-pet-bubble"]').hasPointerCapture(1),
      );
      await mouse.move({ x: from.x - 55, y: from.y - 45 });
      await pet.waitForFunction(
        () =>
          document.querySelector('[data-testid="desktop-pet-surface"]')?.dataset.dragging ===
          "true",
      );
      await pet.locator('[data-testid="pet-sprite"][data-action="runningLeft"]').waitFor();
    } finally {
      await mouse.up();
    }
    const moved = await app.evaluate(() => globalThis.petInputMoved);
    assert.ok(moved.x !== before.x || moved.y !== before.y);
    assert.equal(app.windows().length, 3, "拖气泡不能打开 chat");
    await clickThrough({ x: sprite.x + sprite.width / 2, y: sprite.y + 2 });
    assert.equal(app.windows().length, 3, "松手后点击透明区域不能打开快捷对话");
    await page.evaluate(() => globalThis.__sendFixture.activity("completedSuccess"));
    const outside = await screenPoint({ x: -15, y: -15 });
    await mouse.move(outside);
    try {
      await pet.waitForFunction(() => {
        const node = document.querySelector('[data-testid="desktop-pet-bubble"]');
        return node && getComputedStyle(node).visibility === "hidden";
      });
    } catch (error) {
      t.diagnostic(
        JSON.stringify(
          await app.evaluate(async ({ BrowserWindow }) =>
            Promise.all(
              BrowserWindow.getAllWindows().map(async (w) => ({
                id: w.id,
                visible: w.isVisible(),
                name: await w.webContents.executeJavaScript("window.name"),
              })),
            ),
          ),
        ),
      );
      throw error;
    }
    await clickThrough({ x: bubbleBox.x + 20, y: bubbleBox.y + 12 });
    await app.evaluate(({ Menu }) => {
      globalThis.originalInputPopup = Menu.prototype.popup;
      Menu.prototype.popup = function (options) {
        const selected = this.items.find((item) => item.label === globalThis.inputScaleChoice);
        selected?.click(selected, options.window, {});
        options.callback();
      };
    });
    try {
      for (const scale of [0.5, 2, 1]) {
        await app.evaluate((_electron, scale) => {
          globalThis.inputScaleChoice = `${scale}×`;
        }, scale);
        await pet.getByTestId("desktop-pet-body").click({ button: "right" });
        await pet.waitForFunction(
          (scale) =>
            Number(document.querySelector('[data-testid="desktop-pet-surface"]').dataset.scale) ===
            scale,
          scale,
        );
        await clickThrough({ x: sprite.x + sprite.width / 2, y: sprite.y + 2 });
      }
    } finally {
      await app.evaluate(({ Menu }) => {
        Menu.prototype.popup = globalThis.originalInputPopup;
      });
    }
    const id = await pet.evaluate(() => window.name.slice("lcode-pet-".length));
    assert.equal(
      await page.evaluate(
        async (id) =>
          window.lcode
            .controlQuickConversationWindow({
              id,
              kind: "chat",
              action: "input-regions",
              regions: [],
              pointerInside: false,
            })
            .then(
              () => false,
              () => true,
            ),
        id,
      ),
      true,
    );
  },
);
