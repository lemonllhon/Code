import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";
import { cleanupFixtureDirectory, desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
test(
  "real BrowserGuestManager preserves hidden form state and closes owned guest resources",
  { timeout: 60_000 },
  async (t) => {
    await mkdir(join(desktopRoot, "node_modules/.cache"), { recursive: true });
    const directory = await mkdtemp(join(desktopRoot, "node_modules/.cache/browser-resources-"));
    let electron;
    t.after(async () => {
      await electron?.close();
      await cleanupFixtureDirectory(directory);
    });
    await writeFile(
      join(directory, "index.html"),
      '<!doctype html><webview style="width:600px;height:400px" src="data:text/html,<input id=field><title>fixture</title>"></webview>',
    );
    const source = JSON.stringify(
      resolve(desktopRoot, "src/main/browser-view/browserGuestManager.ts").replaceAll("\\", "/"),
    );
    await build({
      stdin: {
        resolveDir: desktopRoot,
        contents: `
    import{app,BrowserWindow,webContents}from'electron';import{BrowserGuestManager}from ${source};
    app.setPath('userData',${JSON.stringify(join(directory, "profile"))});
    // 将截图停在真实 guest 已选定、合成表面尚未返回的阶段，使用事件确认崩溃时序。
    globalThis.preparing = Promise.withResolvers();
    globalThis.surface = Promise.withResolvers();
    const coordinator = {
      prepare(input) {
        globalThis.preparing.resolve(input);
        return globalThis.surface.promise;
      },
    };
    globalThis.manager = new BrowserGuestManager(
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, coordinator,
    );
    app.whenReady().then(async()=>{globalThis.fixtureWindow=new BrowserWindow({show:false,webPreferences:{webviewTag:true}});await globalThis.fixtureWindow.loadFile(${JSON.stringify(join(directory, "index.html"))});}).catch(error=>{console.error(error);app.exit(1)});
    app.on('window-all-closed',()=>app.quit());
  `,
      },
      outfile: join(directory, "main.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      packages: "external",
      external: ["electron"],
      logLevel: "silent",
      plugins: [
        {
          name: "workspace-public-entries",
          setup(builder) {
            builder.onResolve({ filter: /(?:^|\/)logger\.js$/ }, () => ({
              path: "logger",
              namespace: "log-port",
            }));
            builder.onLoad({ filter: /.*/, namespace: "log-port" }, () => ({
              contents: "export const logger={info(){},warn(){},debug(){},error(){}};",
              loader: "js",
            }));
            builder.onResolve({ filter: /^@lcode\/(shared|model-option-map)$/ }, (args) => ({
              path: resolve(
                desktopRoot,
                args.path === "@lcode/shared"
                  ? "../shared/src/index.ts"
                  : "../model-option-map/src/index.ts",
              ),
            }));
          },
        },
      ],
    });
    electron = await _electron.launch({
      args: [join(directory, "main.mjs")],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_TEST_CONTEXT: undefined },
    });
    const processOutput = [];
    electron.process().stderr.on("data", (data) => processOutput.push(String(data)));
    const page = await electron.firstWindow().catch((error) => {
      throw new Error(`${error.message}\n${processOutput.join("")}`, { cause: error });
    });
    const guestId = await electron.evaluate(async ({ webContents }) => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const guest = webContents.getAllWebContents().find((item) => item.getType() === "webview");
        if (guest && !guest.isLoading()) return guest.id;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw Error("guest did not load");
    });
    assert.equal(
      await electron.evaluate(
        (_, id) => globalThis.manager.attachGuest("fixture-tab", id).ok,
        guestId,
      ),
      true,
    );
    const write = await electron.evaluate(() =>
      globalThis.manager.execute("fixture-tab", {
        method: "evaluate",
        tabId: "fixture-tab",
        expression:
          "(()=>{document.getElementById('field').value='unsaved';window.resourceMarker=42;return true})()",
      }),
    );
    assert.equal(write.ok, true, JSON.stringify(write));
    await page.locator("webview").evaluate((view) => (view.style.display = "none"));
    assert.equal(
      await electron.evaluate(
        async ({ webContents }, id) =>
          webContents
            .fromId(id)
            .executeJavaScript("document.getElementById('field').value+'|'+window.resourceMarker"),
        guestId,
      ),
      "unsaved|42",
    );
    await page.locator("webview").evaluate((view) => (view.style.display = "block"));
    assert.equal(
      await electron.evaluate(
        ({ webContents }, id) => webContents.fromId(id).isDestroyed(),
        guestId,
      ),
      false,
    );
    await t.test(
      "a guest crash interrupts its screenshot and the same tab can rebind",
      async () => {
        const createGuest = () =>
          page.evaluate(async () => {
            const guest = document.createElement("webview");
            guest.id = "crash-target";
            guest.partition = "isolated-guest";
            guest.src = "data:text/html,<title>isolated</title><button>settings</button>";
            const ready = new Promise((resolve) =>
              guest.addEventListener("dom-ready", resolve, { once: true }),
            );
            document.body.append(guest);
            await ready;
            return guest.getWebContentsId();
          });
        const targetId = await createGuest();
        const result = await electron.evaluate(
          async ({ webContents }, { targetId, guestId }) => {
            const manager = globalThis.manager;
            const target = webContents.fromId(targetId);
            const sibling = webContents.fromId(guestId);
            const owner = globalThis.fixtureWindow.webContents;
            // Electron 可让多个页面共享渲染进程，仅允许对独占进程的测试页注入崩溃。
            const targetPid = target.getOSProcessId();
            if (
              !targetPid ||
              targetPid === sibling.getOSProcessId() ||
              targetPid === owner.getOSProcessId()
            ) {
              throw Error("crash target must have a dedicated renderer");
            }
            const binding = manager.attachGuest("crash-tab", targetId);
            if (!binding.ok) throw Error(binding.reason);
            const idle = new Promise((resolve) => target.debugger.once("detach", resolve));
            await manager.execute("crash-tab", { method: "turnEnded" });
            await idle;
            if (target.debugger.isAttached()) throw Error("debugger was not released");
            const click = await manager.execute("crash-tab", {
              method: "click",
              tabId: "crash-tab",
              x: 20,
              y: 16,
            });
            if (!click.ok || !target.debugger.isAttached())
              throw Error("click failed to restore CDP");
            const capture = manager.execute("crash-tab", {
              method: "screenshot",
              tabId: "crash-tab",
            });
            const request = await globalThis.preparing.promise;
            const gone = new Promise((resolve) =>
              target.once("render-process-gone", (_event, details) => resolve(details.reason)),
            );
            target.forcefullyCrashRenderer();
            const reason = await gone;
            if (!request.signal.aborted) throw Error("guest exit left its screenshot running");
            if (target.debugger.isAttached()) throw Error("guest exit left CDP attached");
            const released = Promise.withResolvers();
            globalThis.surface.resolve({
              webContentsId: targetId,
              surfaceScale: 1,
              release: () => released.resolve(),
            });
            const screenshot = await capture;
            await released.promise;
            const detached = await manager.detachGuestBeforeReplacement("crash-tab", targetId, 0);
            return {
              reason,
              detached,
              screenshot,
              generation: binding.guestGeneration,
            };
          },
          { targetId, guestId },
        );
        assert.ok(["killed", "crashed"].includes(result.reason), result.reason);
        assert.equal(result.screenshot.ok, false);
        assert.equal(result.screenshot.error.code, "cancelled");
        assert.equal(result.detached, true);
        await page.locator("#crash-target").evaluate((view) => view.remove());
        const replacementId = await createGuest();
        const recovered = await electron.evaluate(async (_, id) => {
          const manager = globalThis.manager;
          const binding = manager.attachGuest("crash-tab", id);
          const read = (tabId, expression) =>
            manager.execute(tabId, { method: "evaluate", tabId, expression });
          return {
            binding,
            replacement: await read("crash-tab", "document.title"),
            sibling: await read("fixture-tab", "window.resourceMarker"),
          };
        }, replacementId);
        assert.equal(recovered.binding.guestGeneration, result.generation + 1);
        assert.equal(recovered.replacement.value, "isolated");
        assert.equal(recovered.sibling.value, 42);
        await electron.evaluate(async (_, id) => {
          if (!(await globalThis.manager.detachGuestBeforeReplacement("crash-tab", id, 0)))
            throw Error("replacement detach failed");
        }, replacementId);
        await page.locator("#crash-target").evaluate((view) => view.remove());
      },
    );
    await electron.evaluate(() => globalThis.manager.disposeAll());
    await page.locator("webview").evaluateAll((views) => views.forEach((view) => view.remove()));
    await page.waitForFunction(() => !document.querySelector("webview"));
    assert.deepEqual(
      await electron.evaluate(() => globalThis.manager.listGuestWebContentsIds()),
      [],
    );
    // 真 guest 销毁由 native destroyed 确认，不能把 renderer 发出 remove 当作已退出。
    await electron.evaluate(async ({ webContents }, id) => {
      const deadline = Date.now() + 10_000;
      while (webContents.fromId(id) && Date.now() < deadline)
        await new Promise((done) => setTimeout(done, 20));
      if (webContents.fromId(id)) throw Error("guest still live");
    }, guestId);
  },
);
