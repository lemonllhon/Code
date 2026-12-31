import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

export function resolveFixtureElectron(env = process.env) {
  const binary = env.LCODE_CUA_TEST_ELECTRON;
  if (!binary || !isAbsolute(binary)) {
    throw new Error(
      "Set LCODE_CUA_TEST_ELECTRON to the absolute path of a test Electron executable.",
    );
  }
  return binary;
}

// 独立分支不再有同级 desktop 和它的 Playwright 依赖。测试窗口只通过私有 IPC
// 报告就绪和输入框值，不访问已有应用或用户 profile。
const fixture = `
const { app, BrowserWindow, screen } = require("electron");
const windows = [];
const background = process.env.LCODE_TEST_BACKGROUND === "1";
app.commandLine.appendSwitch("force-renderer-accessibility");
process.on("disconnect", () => app.quit());
app.whenReady().then(async () => {
  const { x, y, width } = screen.getPrimaryDisplay().workArea;
  const size = Math.min(640, Math.floor(width / 2));
  for (const title of JSON.parse(process.env.LCODE_TEST_TITLES)) {
    // 前一窗口尚未首帧就被下一窗口遮挡时，UIA 只暴露空 web_area。
    const win = new BrowserWindow({
      show: !background,
      x: x + windows.length * size, y: y + 30, width: size, height: 400, title,
      webPreferences: { backgroundThrottling: false },
    });
    windows.push(win);
    await win.loadURL("data:text/html," + encodeURIComponent(
      "<title>" + title + "</title><label>Fixture input<input aria-label='Fixture input'></label>" +
      (background ? "<button onclick='window.clicked++'>Fixture button</button><script>window.clicked=0</script>" : "")));
    if (background && process.env.LCODE_TEST_SEED === "1") {
      await win.webContents.executeJavaScript("document.querySelector('input').value = 'seed'");
    }
    if (background) win.showInactive();
    await win.webContents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  }
  process.on("message", async command => {
    if (command === "close") app.quit();
    if (command === "inspect" && background) process.send({
      focused: windows[0].isFocused(),
      ...await windows[0].webContents.executeJavaScript("({clicked:window.clicked,value:document.querySelector('input').value})")
    });
    if (command === "read") process.send(await Promise.all(windows.map(win =>
      win.webContents.executeJavaScript("document.querySelector('input').value"))));
  });
  process.send("ready");
});
`;

export async function launchDesktopFixture(
  twoWindows = false,
  { background = false, seed = false } = {},
) {
  const execPath = resolveFixtureElectron();
  const root = await mkdtemp(join(tmpdir(), "lcode-cua-fixture-"));
  const title = "LCode-" + randomUUID();
  const entry = join(root, "fixture.cjs");
  let child;
  const close = async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit", { signal: AbortSignal.timeout(5_000) });
      if (child.connected) child.send("close", () => {});
      try {
        await exited;
      } catch {
        const killed = once(child, "exit", { signal: AbortSignal.timeout(5_000) });
        child.kill();
        await killed;
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  };
  const receive = async () => {
    const guard = new AbortController();
    const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(15_000)]);
    try {
      return await Promise.race([
        once(child, "message", { signal }).then(([value]) => value),
        once(child, "exit", { signal }).then(() => {
          throw new Error("Fixture exited.");
        }),
      ]);
    } finally {
      guard.abort();
    }
  };
  try {
    await writeFile(entry, fixture);
    const env = {
      ...process.env,
      LCODE_TEST_SEED: seed ? "1" : "0",
      LCODE_TEST_BACKGROUND: background ? "1" : "0",
      LCODE_TEST_TITLES: JSON.stringify(twoWindows ? [title, title + "-other"] : [title]),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    child = fork(entry, ["--user-data-dir=" + join(root, "profile")], {
      cwd: root,
      execPath,
      env,
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    if ((await receive()) !== "ready") throw new Error("Invalid fixture readiness message.");
    return {
      title,
      pid: child.pid,
      close,
      inspect() {
        const result = receive();
        child.send("inspect", () => {});
        return result;
      },
      read() {
        const result = receive();
        child.send("read", () => {});
        return result;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
