import assert from "node:assert/strict";

export async function checkBusyMove(electron, page, tabId, guestId) {
  // 保留真实的设备尺寸命令，只延后 ACK。在 Chromium 已处理请求、Main 仍等待结果时点击拆窗。
  await electron.evaluate(
    async ({ webContents }, { guestId, tabId }) => {
      const client = webContents.fromId(guestId).debugger;
      const send = client.sendCommand;
      const sent = Promise.withResolvers();
      const ack = Promise.withResolvers();
      globalThis.moveDecision = Promise.withResolvers();
      client.sendCommand = async function (method, ...args) {
        const result = await send.call(this, method, ...args);
        if (method === "Emulation.setDeviceMetricsOverride") {
          this.sendCommand = send;
          sent.resolve(true);
          await ack.promise;
        }
        return result;
      };
      const pending = globalThis.manager.updateViewportFromRenderer(
        tabId,
        { width: 1280, height: 720 },
        globalThis.owner.id,
      );
      globalThis.finishViewport = () => {
        ack.resolve();
        return pending;
      };
      if (!(await Promise.race([sent.promise, pending]))) {
        throw new Error("viewport change completed without a CDP command");
      }
    },
    { guestId, tabId },
  );
  let allowed;
  let error;
  try {
    await page.getByRole("button", { name: "在独立窗口中打开" }).click();
    allowed = await electron.evaluate(() => globalThis.moveDecision.promise);
  } finally {
    error = await electron.evaluate(() =>
      globalThis.finishViewport().then(
        () => null,
        (failure) => failure.message,
      ),
    );
  }
  assert.deepEqual(
    { allowed, error },
    { allowed: false, error: null },
    "an outstanding device metrics command must survive a rejected window move",
  );
  assert.equal(await page.locator("webview").evaluate((view) => view.getWebContentsId()), guestId);
}

async function checkMaximize(electron, page, guestId) {
  // Linux 的无窗口管理器 CI 不会发送原生最大化事件，仍覆盖拆出与放回。
  if (process.platform === "linux") return;
  const host = await electron.browserWindow(page);
  for (const maximize of [true, false]) {
    const size = await host.evaluate(async (win, maximize) => {
      const changed = new Promise((resolve) =>
        win.once(maximize ? "maximize" : "unmaximize", resolve),
      );
      if (maximize) win.maximize();
      else win.unmaximize();
      await changed;
      return win.getContentSize();
    }, maximize);
    await page.waitForFunction(
      ([width, height]) => innerWidth === width && innerHeight === height,
      size,
    );
    assert.equal(
      await page.locator("webview:visible").evaluate((view) => view.getWebContentsId()),
      guestId,
    );
  }
  await host.dispose();
}

export async function checkWindowRoundTrip(electron, page, tabId, firstGuest, errors) {
  const readGuest = async (host) => {
    await host.locator("webview:visible").waitFor();
    await host.waitForFunction((tabId) => {
      const view = document.querySelector(
        `[data-browser-use-tab-id="${CSS.escape(tabId)}"] webview`,
      );
      try {
        return view?.getURL().endsWith("#guest-admission");
      } catch {
        // Electron 此时可能只插入了节点，尚未向它写入新的 guest id。
        return false;
      }
    }, tabId);
    const result = await electron.evaluate(
      (_, tabId) =>
        globalThis.browserCommand("parent", {
          method: "evaluate",
          tabId,
          expression: `(() => {
            const input = document.body.appendChild(document.createElement("input"));
            input.focus();
            return [location.hash, innerWidth, innerHeight, document.activeElement === input];
          })()`,
        }),
      tabId,
    );
    assert.deepEqual(result.value, ["#guest-admission", 1280, 720, true], JSON.stringify(result));
    const guestId = await host.locator("webview:visible").evaluate((view) => {
      (window.opener ?? window).__previousGuest = { view, owner: view.ownerDocument };
      return view.getWebContentsId();
    });
    const native = await electron.browserWindow(host);
    const expectedHost = await native.evaluate((win) => win.webContents.id);
    await native.dispose();
    const actualHost = await electron.evaluate(
      ({ webContents }, id) => webContents.fromId(id).hostWebContents.id,
      guestId,
    );
    assert.equal(actualHost, expectedHost, "guest must belong to the window displaying it");
    return guestId;
  };
  const assertReleasedInPlace = async () =>
    assert.equal(
      await page.evaluate(() => {
        const { view, owner } = window.__previousGuest;
        return !view.isConnected && view.ownerDocument === owner;
      }),
      true,
      "a webview must be removed from its original document before moving the pane",
    );
  await page.evaluate(() => window.__sideRecovery.toggle());
  assert.equal(await readGuest(page), firstGuest);
  await checkMaximize(electron, page, firstGuest);
  const [child] = await Promise.all([
    electron.waitForEvent("window"),
    page.getByRole("button", { name: "在独立窗口中打开" }).click(),
  ]);
  child.on("pageerror", (error) => errors.push(error.message));
  await child.getByTestId("tool-window-header").waitFor();
  await assertReleasedInPlace();
  const detachedGuest = await readGuest(child);
  assert.notEqual(detachedGuest, firstGuest);
  await checkMaximize(electron, child, detachedGuest);
  // 网页宿主属于独立窗口，截图仍由原任务发起，验收原有截图表面准备和释放链路。
  const screenshot = await electron.evaluate(
    (_, tabId) => globalThis.browserCommand("parent", { method: "screenshot", tabId }),
    tabId,
  );
  assert.equal(screenshot.ok, true, JSON.stringify(screenshot.error));
  assert.equal(screenshot.image.mimeType, "image/png");
  const png = Buffer.from(screenshot.image.base64, "base64");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280, 720]);
  await Promise.all([
    child.waitForEvent("close"),
    child.getByRole("button", { name: "放回右侧" }).click(),
  ]);
  await assertReleasedInPlace();
  assert.notEqual(await readGuest(page), detachedGuest);
}
