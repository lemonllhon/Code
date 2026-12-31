import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

// Windows GUI 专用。仅查询命中，不移动系统指针或注入系统级输入。
function win32HitTest(point, expectedWindow, draggable) {
  const koffi = require("koffi");
  const user32 = koffi.load("user32.dll");
  const dpi = user32.func("intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)");
  const ancestor = user32.func("uintptr_t __stdcall GetAncestor(uintptr_t,uint32_t)");
  const fromPoint = user32.func("WindowFromPoint", "uintptr_t", [
    koffi.struct({ x: "int32_t", y: "int32_t" }),
  ]);
  const send = user32.func(
    "intptr_t __stdcall SendMessageW(uintptr_t, uint32_t, uintptr_t, intptr_t)",
  );
  const previous = dpi(-4); // 跟 Electron 使用相同的逐显示器 DPI 物理坐标。
  try {
    assert.equal(Number(ancestor(fromPoint(point), 2)), expectedWindow);
    if (draggable) {
      // 由系统对整窗做真实命中测试，不能只断言 CSS，否则点击穿透也会误报通过。
      const WM_NCHITTEST = 0x84,
        HTCAPTION = 2;
      assert.equal(
        Number(send(expectedWindow, WM_NCHITTEST, 0, (point.y << 16) | (point.x & 0xffff))),
        HTCAPTION,
      );
    }
  } finally {
    dpi(previous);
  }
}

// $env:LCODE_CUA_PREVIEW_E2E="1" 后执行 node --test packages/desktop/scripts/cua-preview-drag.e2e.test.mjs

test(
  "Computer Use preview moves away from the queue and keeps its position",
  {
    skip: process.env.LCODE_CUA_PREVIEW_E2E !== "1" || process.platform !== "win32",
    timeout: 45_000,
  },
  async (t) => {
    const cache = join(desktopRoot, "node_modules/.cache");
    await mkdir(cache, { recursive: true });
    const directory = await mkdtemp(join(cache, "cua-preview-"));
    let app;
    t.after(async () => {
      try {
        await app?.close();
      } finally {
        await cleanupFixtureDirectory(directory);
      }
    });
    const entry = join(directory, "fixture.cjs");
    await build({
      stdin: {
        contents: `
    import {app, BrowserWindow, screen, nativeImage} from "electron";
    import { EventEmitter } from "node:events";
    import { attachCuaDesktopEffects } from "./src/main/windows/cuaDesktopEffects.ts";
    app.disableHardwareAcceleration();
    app.whenReady().then(async()=>{
      const area = screen.getPrimaryDisplay().workArea;
      const width = Math.min(460, area.width), height = Math.min(300, area.height);
      const win = new BrowserWindow({frame:false,show:false,width,height,x:area.x+area.width-width,y:area.y+area.height-height});
      const send = attachCuaDesktopEffects(new EventEmitter(),win,()=>true);
      globalThis.owner = win;
      globalThis.pip = () => BrowserWindow.getAllWindows().find(window => window !== win);
      globalThis.frame = (color) => {
        const png = nativeImage.createFromBitmap(Buffer.from([color,0,0,255]), { width:1, height:1 }).toPNG();
        send({ requestId: String(color), command:{ kind:"preview", data:png.toString("base64") } });
      };
      await win.loadURL("data:text/html,<button style='position:fixed;inset:0' onclick='this.textContent=1'>0</button>");
      win.show();
    });
    `,
        resolveDir: desktopRoot,
      },
      outfile: entry,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    app = await _electron.launch({
      executablePath: require("electron"),
      args: [entry, "--user-data-dir=" + join(directory, "profile")],
      env,
    });
    const page = await app.firstWindow();
    const button = page.getByRole("button");
    await button.waitFor();
    await page.waitForFunction(() => document.hasFocus());
    async function show(color) {
      const shown = app.waitForEvent("window");
      await app.evaluate((value) => globalThis.frame(value), color);
      const preview = await shown;
      await preview.waitForFunction(
        () => document.images[0]?.naturalWidth === 1 && !document.hidden,
      );

      return preview;
    }
    const preview = await show(1);
    const original = await app.evaluate(({ screen }) => {
      const { owner } = globalThis;
      const pip = globalThis.pip();
      const bounds = pip.getBounds();
      const queue = owner.getContentBounds();
      const center = {
        x: bounds.x + Math.floor(bounds.width / 2),
        y: bounds.y + Math.floor(bounds.height / 2),
      };
      const handle = (win) => {
        const value = win.getNativeWindowHandle();
        return value.length === 8 ? Number(value.readBigUInt64LE()) : value.readUInt32LE();
      };
      return {
        bounds,
        center: screen.dipToScreenPoint(center),
        previewHandle: handle(pip),
        ownerHandle: handle(owner),
        queueX: center.x - queue.x,
        queueY: center.y - queue.y,
        focusable: pip.isFocusable(),
      };
    });

    assert.equal(original.focusable, false);
    win32HitTest(original.center, original.previewHandle, true);
    // 系统标题栏拖动已经通过命中验证，用 setPosition 模拟拖动结果，避免劫持真实鼠标。
    const moved = await app.evaluate(({ screen }) => {
      const pip = globalThis.pip();
      const area = screen.getPrimaryDisplay().workArea;
      for (let step = 0; step < 7; step++) pip.setPosition(area.x + 40 + step * 2, area.y + 40);
      return pip.getBounds();
    });
    assert.notEqual(moved.x, original.bounds.x);
    // 逐次变小是 Windows 隐形边框导致的回归，允许非整数缩放的舍入误差。
    for (const key of ["width", "height"])
      assert.ok(Math.abs(moved[key] - original.bounds[key]) <= 4);
    win32HitTest(original.center, original.ownerHandle, false);
    assert.equal(await button.textContent(), "0");
    assert.ok(await page.evaluate(() => document.hasFocus()));
    const src = await preview.evaluate(() => document.images[0].src);
    await app.evaluate(() => globalThis.frame(2));
    await preview.waitForFunction(
      (previous) => document.images[0].src !== previous && document.images[0].complete,
      src,
    );
    const position = () => app.evaluate(() => globalThis.pip().getBounds());
    assert.deepEqual(await position(), moved);
    await page.mouse.click(original.queueX, original.queueY);
    assert.equal(await button.textContent(), "1");
    const closed = preview.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => {
      globalThis.other = new BrowserWindow({ width: 180, height: 90, show: true });
      globalThis.other.focus();
    });
    await closed;
    await app.evaluate(() => {
      globalThis.owner.focus();
      globalThis.other.destroy();
    });
    await page.waitForFunction(() => document.hasFocus());
    await show(3);
    const restored = await position();
    for (const key of ["x", "y"]) assert.ok(Math.abs(restored[key] - moved[key]) <= 1);
  },
);
