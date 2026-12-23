import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { _electron } from "playwright-core";
import { desktopRoot, loadSource } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");

test("native macOS close remains a window action, distinct from returning from settings", async (t) => {
  const { handleDarwinWindowCloseRequest } = await loadSource(
    t,
    "src/main/windows/desktopDarwinCloseBehavior.ts",
  );
  const actions = [];
  const win = {
    isFullScreen: () => true,
    setFullScreen: (value) => actions.push(value),
    hide: () => actions.push("hide"),
  };
  const close = (forceQuit) =>
    handleDarwinWindowCloseRequest({ win, forceQuit, label: "test", logger: { info() {} } });
  assert.equal(close(false), true);
  win.isFullScreen = () => false;
  assert.equal(close(false), true);
  assert.equal(close(true), false);
  assert.deepEqual(actions, [false, "hide"]);
});

test(
  "desktop settings return keeps the original tab, guest, draft and native window",
  { timeout: 60_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "lcode-settings-return-"));
    let electron;
    t.after(async () => {
      await electron?.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    await build({
      stdin: {
        resolveDir: resolve(desktopRoot, "../ui/src"),
        contents: `
        import { createTabStore, isSettingsTab } from "./features/app-shell/store/tabStore.ts";
        import { bindDesktopContextClose } from "./features/app-shell/bootstrap/desktopContextClose.ts";
        import { CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT } from "./shared/lib/closeActiveContext.ts";
        const store = createTabStore(null);
        const tab = store.getState();
        const owner = tab.addTab("/repo");
        tab.addTab("/repo", {workspaceIdentity:"other", remoteSessionId:"remote"});
        tab.activateTab(owner);
        window.store = store;
        window.commands = [];
        const platform = {
          onCloseActiveContextRequest(handler) { window.closeContext = handler; return () => {delete window.closeContext} },
          async executeDesktopCommand(id) { window.commands.push(id) },
        };
        window.bind = (mac) => { window.unbind?.(); window.unbind = bindDesktopContextClose(platform, store, mac) };
        window.bind(true);
        window.addEventListener(CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT, (event) => {
          window.commands.push("pane");
          if (window.consumePane) event.preventDefault();
        });
        document.querySelector("#settings").onclick = tab.openSettingsTab;
        document.querySelector("#back").onclick = tab.returnFromSettings;
        store.subscribe(state => {
          const settings = state.tabs.some(item => state.activeTabId === item.id && isSettingsTab(item));
          document.querySelector("main").inert = settings;
          document.querySelector("section").hidden = !settings;
        });
        window.returned = () => store.getState().activeTabId === owner;
        const guest = document.querySelector("webview");
        guest.addEventListener("dom-ready", (event) => {
          window.guest = event.currentTarget.getWebContentsId();
        });
        guest.src = "data:text/plain,guest";
      `,
      },
      bundle: true,
      tsconfig: resolve(desktopRoot, "../ui/tsconfig.json"),
      outfile: join(dir, "page.js"),
    });
    await writeFile(
      join(dir, "index.html"),
      `<main><input id="draft"><button id="settings">Settings</button>
    <webview></webview></main>
    <section hidden><button id="back">Back</button><input id="edit"></section>
    <script src="page.js"></script>`,
    );
    await writeFile(
      join(dir, "main.cjs"),
      `
    const {app, BrowserWindow} = require("electron");
    app.setPath("userData", require("node:path").join(__dirname, "profile"));
    app.whenReady().then(() => {
      const win = new BrowserWindow({show: false, webPreferences:{webviewTag:true}});
      if (process.platform === "darwin") win.showInactive();
      win.loadFile(require("node:path").join(__dirname, "index.html"));
    });
  `,
    );
    electron = await _electron.launch({
      executablePath: require("electron"),
      args: [join(dir, "main.cjs")],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, NODE_TEST_CONTEXT: undefined },
    });
    const page = await electron.firstWindow();
    await page.waitForFunction(() => window.guest > 0);
    const guest = await page.evaluate(() => window.guest);
    await page.locator("#draft").fill("draft");
    const open = () => page.locator("#settings").click();
    const current = () => page.evaluate(() => window.returned());
    const commands = () => page.evaluate(() => window.commands);
    const close = () => page.evaluate(() => window.closeContext());
    for (const full of [false, true]) {
      if (full) {
        await electron.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0];
          const entered = new Promise((done) => win.once("enter-full-screen", () => done()));
          win.setFullScreen(true);
          await entered;
        });
      }
      await open();
      await page.locator("#back").click();
      assert.equal(await current(), true);
      await open();
      await close();
      assert.deepEqual(
        await commands(),
        [],
        "settings must consume close before the hidden pane or native window",
      );
      assert.equal(await current(), true);
      await open();
      await page.locator("#edit").press("Escape");
      assert.equal(await current(), false);
      await page.locator("#back").press("Shift+Escape");
      assert.equal(await current(), false);
      await page.evaluate(() =>
        document.body.appendChild(document.createElement("aside")).setAttribute("role", "dialog"),
      );
      await page.keyboard.press("Escape");
      assert.equal(await current(), false);
      await page.evaluate(() => {
        document.querySelector("aside").remove();
        document.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
      });
      await page.keyboard.press("Escape");
      assert.equal(await current(), false);
      assert.equal(
        await page.evaluate(() =>
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              isComposing: true,
              cancelable: true,
            }),
          ),
        ),
        true,
      );
      assert.equal(await current(), false);
      await page.evaluate(() => {
        window.addEventListener(
          "keydown",
          (event) => {
            window.keyHandled = event.defaultPrevented;
          },
          { once: true },
        );
      });
      await page.keyboard.press("Escape");
      assert.equal(await current(), true, "plain Escape returns to the original workspace");
      assert.equal(
        await page.evaluate(() => window.keyHandled),
        true,
        "consume Escape before native fallback",
      );
      assert.equal(await page.locator("#draft").inputValue(), "draft");
      assert.equal(
        await page.evaluate(() => document.querySelector("webview").getWebContentsId()),
        guest,
      );
      assert.deepEqual(
        await electron.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((w) => w.isFullScreen()),
        ),
        [full],
      );
    }
    await page.evaluate(() => {
      window.bind(false);
      window.consumePane = true;
    });
    await open();
    await page.keyboard.press("Escape");
    assert.equal(await current(), false);
    await close();
    assert.equal(await current(), true);
    await close();
    assert.deepEqual(await commands(), ["pane"]);
    await page.evaluate(() => {
      window.consumePane = false;
      const state = window.store.getState();
      state.openSettingsTab();
      for (const tab of state.tabs) if (tab.kind === "workspace") state.closeTab(tab.id);
      if (window.store.getState().activeWorkspacePath) throw new Error("Expected settings only");
    });
    await close();
    assert.deepEqual(await commands(), ["pane", "pane", "closeWindow"]);
    assert.equal(
      await page.evaluate(() => {
        window.unbind();
        return window.closeContext;
      }),
      undefined,
    );
  },
);
