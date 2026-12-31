import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

import { resolveDesktopProductIdentity } from "../../desktop/scripts/desktop-product-identity.mjs";

export function assertPackagedHelperIdentity(health, pid, version) {
  // 归档清单不能证明响应来自本次启动的进程。仅在发布验收时强制匹配，开发环境仍可兼容旧版。
  if (!Number.isSafeInteger(pid) || pid < 1 || health?.pid !== pid)
    throw new Error("Packaged Helper PID mismatch");
  if (health.helperVersion !== version)
    throw new Error(
      `Packaged Helper version mismatch: expected ${version}, received ${health.helperVersion ?? "unknown"}`,
    );
}

export function resolvePackagedProbe(dist, platform, arch, env = process.env) {
  if (!["win32", "linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch)) {
    throw new Error("Unsupported Computer Use test target");
  }
  // 与 bundle 共用产品身份，缺省环境生成 Preview，不能误测同一目录里的旧正式包。
  const { productName: product, linuxExecutableName } = resolveDesktopProductIdentity(env);
  const suffix = arch === "arm64" ? "-arm64" : "";
  if (platform === "darwin") {
    const contents = join(dist, "mac" + suffix, product + ".app/Contents");
    const resourcesRoot = join(contents, "Resources");
    const helperRoot = join(resourcesRoot, "cua-helper/LCode Computer Use.app");
    return {
      executable: join(contents, "MacOS", product),
      resourcesRoot,
      helperRoot,
      helperExecutable: join(helperRoot, "Contents/MacOS/LCode Computer Use"),
    };
  }
  const win = platform === "win32";
  const root = join(dist, (win ? "win" : "linux") + suffix + "-unpacked");
  const resourcesRoot = join(root, "resources");
  return {
    executable: join(root, win ? product + ".exe" : linuxExecutableName),
    resourcesRoot,
    helperRoot: join(resourcesRoot, "tools/cua-helper"),
  };
}

// 本函数也作为打包后 node_repl 测试代码执行，不依赖调用方的作用域。
export async function exerciseFixture(computer, fixture) {
  const windows = await computer.list_windows({ app_ref: { pid: fixture.pid } });
  const matches = windows.filter((row) => row.title === fixture.title);
  if (matches.length !== 1) {
    throw new Error("No unique fixture window");
  }
  // AT-SPI 有时仅暴露 Helper 内部可复核的 stableId。仅在目标进程确实只有一个
  // 窗口且随机标题吻合时，允许使用 PID 定位，不伪造数字窗口编号。
  const { window_id } = matches[0];
  if (!Number.isSafeInteger(window_id) && !(windows.length === 1 && window_id === null)) {
    throw new Error("No stable fixture window");
  }
  const app_ref = { pid: fixture.pid, ...(window_id === null ? {} : { window_id }) };
  const state = await computer.get_app_state({ app_ref, disable_diffing: true });
  if (
    state.app?.pid !== fixture.pid ||
    state.window?.window_id !== window_id ||
    state.window?.title !== fixture.title
  )
    throw new Error("Unexpected fixture identity");
  const fields = state.elements.filter((item) => item.editable && item.name === fixture.title);
  if (fields.length !== 1 || !Number.isSafeInteger(fields[0].index))
    throw new Error("Missing fixture field");
  // 仅允许按控件写值，无障碍操作失败时绝不向当前前台窗口发送原始按键。
  const result = await computer.set_value({
    app_ref,
    target: fields[0].index,
    value: fixture.value,
  });
  if (result.action_sent !== true) throw new Error("Fixture input failed");
  return app_ref;
}

export async function launchFixture(directory, title) {
  const require = createRequire(resolve(import.meta.dirname, "../../desktop/package.json"));
  const { _electron } = require("playwright-core");
  const entry = join(directory, "fixture.cjs");
  await writeFile(
    entry,
    `
const { app, BrowserWindow } = require("electron");
app.commandLine.appendSwitch("force-renderer-accessibility");
let window;
app.whenReady().then(async () => {
  window = new BrowserWindow({ width: 620, height: 340, title: "${title}" });
  await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
    // Windows UIA 在重新观察时会重新包装元素，声明唯一 DOM id 供 Helper 校验控件身份。
    '<title>${title}</title><input id="fixture-field" aria-label="${title}">' +
    '<button id="fixture-button" onclick="this.textContent=1">CUA Fixture</button>'));
});
app.on("window-all-closed", () => app.quit());
`,
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = await _electron.launch({
    executablePath: require("electron"),
    args: [entry, "--user-data-dir=" + join(directory, "profile")],
    env,
  });
  try {
    const page = await fixture.firstWindow();
    const field = page.locator("input");
    await field.waitFor();
    return {
      target: { title, pid: await fixture.evaluate(() => process.pid), value: "LCode 中文" },
      read: () => field.inputValue(),
      verifyClick: () =>
        page.locator("#fixture-button").filter({ hasText: /^1$/u }).waitFor({ timeout: 3000 }),
      close: () => fixture.close(),
    };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}
