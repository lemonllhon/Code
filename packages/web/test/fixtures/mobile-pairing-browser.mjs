import { chromium } from "playwright-core";

export const ROOM = "test-room-recovery-1";
export const CAPABILITY = "test-once-pairing-capability";
export const CREDENTIAL = "test-authorized-device-credential";

export function launchBrowser() {
  return chromium.launch({
    headless: true,
    ...(process.env.LCODE_TEST_BROWSER_PATH
      ? { executablePath: process.env.LCODE_TEST_BROWSER_PATH }
      : {}),
  });
}

export async function createWorkerContext(browser, viewport) {
  const context = await browser.newContext({ viewport, locale: "zh-CN" });
  const worker = {
    consumed: false,
    revoked: false,
    busy: false,
    holdBridge: false,
    desktopOffline: false,
    hostBusyResponses: 0,
    pairCalls: 0,
    dataCalls: 0,
    sockets: [],
  };
  await context.addInitScript(() => {
    const originalNow = Date.now.bind(Date);
    globalThis.__pairingClockOffset = 0;
    Date.now = () => originalNow() + globalThis.__pairingClockOffset;
  });
  // 拦截真实浏览器 WebSocket；一次性 capability 与设备撤销仍在网络边界执行。
  await context.routeWebSocket(/\/ws(?:\/pair)?\?/, (socket) => {
    const target = new URL(socket.url());
    if (target.pathname === "/ws/pair") {
      worker.pairCalls += 1;
      if (worker.consumed || target.searchParams.get("auth") !== CAPABILITY) {
        socket.close({ code: 4002, reason: "capability consumed" });
        return;
      }
      worker.consumed = true;
      socket.send(
        JSON.stringify({
          type: "pairing.accepted",
          deviceId: "test-device-1",
          deviceCredential: CREDENTIAL,
        }),
      );
      return;
    }
    worker.dataCalls += 1;
    if (worker.desktopOffline) {
      socket.close({ code: 4004, reason: "room not found" });
      return;
    }
    if (worker.revoked || target.searchParams.get("auth") !== CREDENTIAL) {
      socket.close({ code: 4002, reason: "device credential rejected" });
      return;
    }
    if (worker.hostBusyResponses > 0) {
      worker.hostBusyResponses--;
      socket.close({ code: 1013, reason: "host reconnecting" });
      return;
    }
    if (worker.busy) {
      socket.close({ code: 4008, reason: "room busy" });
      return;
    }
    worker.sockets.push(socket);
    socket.onMessage((message) => {
      if (message === '{"type":"ping"}') socket.send('{"type":"pong"}');
    });
    if (!worker.holdBridge)
      socket.send(
        JSON.stringify({
          type: "bridge.open",
          proto: 1,
          deviceId: "test-device-1",
          resumed: worker.dataCalls > 1,
        }),
      );
  });
  return { context, worker };
}
