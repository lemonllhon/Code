import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY,
  CREDENTIAL,
  ROOM,
  createWorkerContext,
  launchBrowser,
} from "./fixtures/mobile-pairing-browser.mjs";

async function startFixture(t) {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const server = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("./bin/vite.js", import.meta.resolve("vite/package.json"))),
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    { cwd: fileURLToPath(new URL("../", import.meta.url)), windowsHide: true, stdio: "pipe" },
  );
  let output = "";
  let browser;
  t.after(async () => {
    await browser?.close();
    if (process.platform === "win32") {
      const stop = spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      await once(stop, "exit");
    } else {
      server.kill("SIGTERM");
      if (server.exitCode === null) await once(server, "exit");
    }
  });
  server.stdout.on("data", (data) => {
    output += data;
  });
  server.stderr.on("data", (data) => {
    output += data;
  });
  assert.ok(
    await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 45_000);
      const check = () => {
        if (stripVTControlCharacters(output).includes("Local:")) {
          clearTimeout(timer);
          resolve(true);
        }
      };
      server.stdout.on("data", check);
      server.once("exit", () => {
        clearTimeout(timer);
        resolve(false);
      });
      check();
    }),
    output,
  );
  browser = await launchBrowser();
  return {
    browser,
    url: `http://127.0.0.1:${port}/test/fixtures/mobile-pairing-reconnect.html?roomId=${ROOM}#c=${CAPABILITY}`,
  };
}

test(
  "桌面远控页脚在弹框关闭时实时显示状态，并与配对弹框共享订阅",
  { timeout: 240_000 },
  async (t) => {
    const { browser, url } = await startFixture(t);
    const page = await browser.newPage();
    await page.goto(url.replace("?roomId=", "?footer&roomId="), {
      waitUntil: "commit",
    });
    const button = page.getByTestId("footer-remote-control-button");
    const popup = page.getByTestId("mobile-remote-control-panel");
    const emitState = (state, enabled) =>
      page.evaluate(
        (detail) => document.dispatchEvent(new CustomEvent("test-remote-state", { detail })),
        { state, enabled },
      );
    const waitForStatus = (name) =>
      page
        .getByRole("button", { name: `远程控制 · ${name}`, exact: true })
        .waitFor({ timeout: 60_000 });

    await waitForStatus("已启用");
    await popup.waitFor({ state: "detached" });
    await emitState("waiting");
    await waitForStatus("等待远程设备连接");
    await emitState("bridged");
    await waitForStatus("已连接");
    assert.equal(await button.locator("svg.text-success").count(), 1);

    await button.click();
    await popup.waitFor();
    assert.equal(await popup.getByTestId("remote-control-pairing-status").textContent(), "已就绪");
    assert.equal(await page.locator("body").getAttribute("data-remote-subscriptions"), "1");
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "detached" });

    await emitState("reconnecting");
    await waitForStatus("正在恢复连接");
    await emitState("stopped");
    await waitForStatus("已停止");
    await emitState("stopped", false);
    await waitForStatus("已禁用");

    await button.click();
    await popup.getByRole("button", { name: "远程控制设置", exact: true }).click();
    await page.getByRole("button", { name: "重新启用远控", exact: true }).click();
    await page.keyboard.press("Escape");
    await waitForStatus("已停止");
    await page.close();
  },
);

async function connected(page) {
  await page.getByTestId("mobile-pairing-connected").waitFor({ timeout: 20_000 });
}

test("手机远控：关闭页面、后台断连与网络重试不重放配对链接", { timeout: 240_000 }, async (t) => {
  const { browser, url } = await startFixture(t);
  for (const width of [390, 1280]) {
    await t.test(`${width}px：多设备独立允许/拒绝，刷新保留连接与二维码`, async () => {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        locale: "zh-CN",
      });
      try {
        const page = await context.newPage();
        await page.clock.install();
        await page.goto(url.replace(`?roomId=${ROOM}`, `?multi=1&roomId=${ROOM}`));
        const requests = page.getByTestId("remote-control-pairing-device-request");
        await requests.filter({ hasText: "待授权手机" }).waitFor();
        assert.equal(await requests.count(), 2);
        await page
          .getByTestId("remote-control-connections")
          .getByText("已连接电脑", { exact: true })
          .waitFor();
        await page.getByTestId("remote-control-pairing-url").waitFor();
        await requests
          .filter({ hasText: "待授权手机" })
          .getByRole("button", { name: "拒绝", exact: true })
          .click();
        await requests.filter({ hasText: "待授权手机" }).waitFor({ state: "detached" });
        assert.equal(await requests.count(), 1);
        await requests
          .filter({ hasText: "另一台电脑" })
          .getByRole("button", { name: "允许", exact: true })
          .click();
        await page
          .getByTestId("remote-control-connections")
          .getByText("另一台电脑", { exact: true })
          .waitFor();
        assert.equal(await page.getByTestId("remote-control-connections").locator("li").count(), 2);
        await page.getByRole("button", { name: "刷新二维码", exact: true }).click();
        await page.waitForFunction(() =>
          document
            .querySelector('[data-testid="remote-control-pairing-url"]')
            ?.textContent.includes("refreshed-fixture"),
        );
        assert.equal(await page.getByTestId("remote-control-connections").locator("li").count(), 2);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.clock.fastForward(301000);
        await page.getByTestId("remote-control-pairing-url").waitFor({ state: "detached" });
        await page.getByRole("button", { name: "刷新二维码", exact: true }).click();
        await page.getByTestId("remote-control-pairing-url").waitFor();
        assert.equal(await page.getByTestId("remote-control-connections").locator("li").count(), 2);
        await page.getByRole("button", { name: "停止", exact: true }).click();
        await page.getByText("未在等待", { exact: true }).waitFor();
        assert.equal(await page.getByTestId("remote-control-pairing-url").count(), 0);
      } finally {
        await context.close();
      }
    });
  }
  for (const width of [390, 1280]) {
    await t.test(`${width}px：关闭标签页后重新打开原链接`, async () => {
      const { context, worker } = await createWorkerContext(browser, { width, height: 844 });
      try {
        let page = await context.newPage();
        await page.goto(url);
        await connected(page);
        await page.close();
        page = await context.newPage();
        await page.goto(url);
        await connected(page);
        assert.equal(worker.pairCalls, 1);
        assert.equal(worker.dataCalls, 2);
      } finally {
        await context.close();
      }
    });
    await t.test(`${width}px：重启或停止再开启后原入口免重复授权`, async (scenario) => {
      const { context, worker } = await createWorkerContext(browser, { width, height: 844 });
      scenario.after(() => context.close());
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.desktopOffline = true;
      worker.sockets.at(-1).close({ code: 4007, reason: "room stopped" });
      // 原入口只保留房间地址；恢复不能依赖首次二维码中的 capability。
      const originalEntry = url.split("#")[0];
      await page.goto(originalEntry);
      await page.getByText("配对房间不存在,链接可能已失效。", { exact: true }).waitFor();
      await page
        .getByText("请在桌面开启远程控制后，从原入口重试，无需重新扫码。", { exact: true })
        .waitFor();
      assert.ok(await page.evaluate(() => localStorage.getItem("lcode:remote-pairing:device:v1")));
      assert.equal(worker.pairCalls, 1);
      worker.desktopOffline = false;
      await page.getByRole("button", { name: "重试", exact: true }).click();
      await connected(page);
      assert.equal(worker.pairCalls, 1);
      assert.equal(worker.dataCalls, 3);
    });
  }
  await t.test("心跳断连后通过原设备凭据恢复，不重新确认", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      const reload = page.waitForEvent("load");
      worker.sockets.at(-1).close({ code: 4001, reason: "heartbeat timeout" });
      await reload;
      await connected(page);
      assert.equal(worker.pairCalls, 1);
      assert.equal(worker.dataCalls, 2);
    } finally {
      await context.close();
    }
  });
  await t.test("Host 心跳断连期间 1013 自动重试，恢复原设备且不再次配对", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.hostBusyResponses = 2;
      const reload = page.waitForEvent("load");
      worker.sockets.at(-1).close({ code: 1013, reason: "host reconnecting" });
      await reload;
      await connected(page);
      assert.equal(worker.pairCalls, 1);
      assert.equal(worker.dataCalls, 4);
      assert.equal(worker.hostBusyResponses, 0);
      const stored = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("lcode:remote-pairing:device:v1")),
      );
      assert.ok(JSON.stringify(stored).includes(CREDENTIAL));
    } finally {
      await context.close();
    }
  });
  await t.test("busy 重试截止只显示忙碌，不回退已消费 capability", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.busy = true;
      await page.reload();
      await page.waitForFunction(() => document.body.textContent.includes("接入工作区"));
      await page.evaluate(() => {
        globalThis.__pairingClockOffset += 100_000;
      });
      await page
        .getByText("连接暂时被占用，请稍后重试。", { exact: true })
        .waitFor({ timeout: 12_000 });
      assert.equal(worker.pairCalls, 1);
      assert.ok(await page.evaluate(() => localStorage.getItem("lcode:remote-pairing:device:v1")));
    } finally {
      await context.close();
    }
  });
  await t.test("已授权设备撤销后清理凭据，不能重放原链接恢复授权", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.revoked = true;
      await page.reload();
      await page.getByText("配对凭据无效、已被使用或已过期。", { exact: true }).waitFor();
      assert.equal(worker.pairCalls, 1);
      assert.equal(
        await page.evaluate(() => localStorage.getItem("lcode:remote-pairing:device:v1")),
        null,
      );
    } finally {
      await context.close();
    }
  });
  await t.test("接管后的明确撤销立即清理持久凭据", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.sockets.at(-1).close({ code: 4007, reason: "device revoked" });
      await page.waitForFunction(
        () => localStorage.getItem("lcode:remote-pairing:device:v1") === null,
      );
      assert.equal(worker.pairCalls, 1);
    } finally {
      await context.close();
    }
  });
  await t.test("停止房间保留设备授权，打开新房间后免重复确认", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.sockets.at(-1).close({ code: 4007, reason: "room stopped" });
      await page.goto(url.replace(ROOM, "test-room-recovery-2"));
      await connected(page);
      assert.equal(worker.pairCalls, 1);
      assert.equal(
        await page.evaluate(
          () => JSON.parse(localStorage.getItem("lcode:remote-pairing:device:v1")).roomId,
        ),
        "test-room-recovery-2",
      );
    } finally {
      await context.close();
    }
  });
  await t.test("未接管的 bridge.open 超时不能触发整页重连", async () => {
    const { context, worker } = await createWorkerContext(browser, { width: 390, height: 844 });
    try {
      const page = await context.newPage();
      await page.goto(url);
      await connected(page);
      worker.holdBridge = true;
      await page.clock.install();
      await page.reload();
      await page.waitForFunction(() => document.body.textContent.includes("接入工作区"));
      await page.clock.fastForward(16_000);
      await page.getByText("建立数据通道超时。", { exact: true }).waitFor({ timeout: 10_000 });
      assert.equal(worker.pairCalls, 1);
      assert.equal(worker.dataCalls, 2);
    } finally {
      await context.close();
    }
  });
  for (const width of [390, 1280]) {
    await t.test(`${width}px：桌面等待重连面板不展示旧二维码，停止入口可用`, async () => {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        locale: "zh-CN",
      });
      try {
        const page = await context.newPage();
        await page.goto(url.replace(`?roomId=${ROOM}`, `?panel=1&roomId=${ROOM}`));
        await page.getByText("等待远程设备重新连接…", { exact: true }).waitFor();
        assert.equal(await page.getByTestId("remote-control-pairing-url").count(), 0);
        assert.equal(await page.getByText("配对出错", { exact: true }).count(), 0);
        await page.getByRole("button", { name: "停止", exact: true }).click();
        await page.getByTestId("pairing-stopped").waitFor();
      } finally {
        await context.close();
      }
    });
  }
});
