import assert from "node:assert/strict";
import test from "node:test";
import { DesktopBrowserScreenshotSurfaceCoordinator } from "./browserScreenshotSurfaceCoordinator.js";
import { DesktopBrowserScreenshotActivityController } from "./browserScreenshotActivityController.js";
import type {
  BrowserViewScreenshotSurfacePreparePayload,
  BrowserViewScreenshotSurfaceReleasePayload,
} from "@lcode/shared";

test("拆出后的截图只在原窗口登记的真实宿主取帧", () => {
  const frames: number[] = [];
  const contents = (id: number) => ({
    id,
    isDestroyed: () => false,
    capturePage: async () => {
      frames.push(id);
    },
  });
  const owner = { isDestroyed: () => false, webContents: contents(11) };
  const child = { isDestroyed: () => false, webContents: contents(22) };
  const guest = { ...contents(33), hostWebContents: { id: 22 } };
  const controller = new DesktopBrowserScreenshotActivityController({
    fromId: () => owner,
    fromWebContentsId: () => guest,
    resolveToolWindow: (id, host) => (id === 11 && host === 22 ? child : null),
  });
  const acquire = () =>
    controller.acquire({
      windowId: 1,
      webContentsId: 33,
      requestId: "shot",
      reason: "browser-screenshot",
    });
  guest.hostWebContents.id = 44;
  assert.equal(acquire(), undefined);
  guest.hostWebContents.id = 22;
  child.isDestroyed = () => true;
  assert.equal(acquire(), undefined);
  child.isDestroyed = () => false;
  const lease = acquire();
  assert.ok(lease);
  try {
    assert.deepEqual(new Set(frames), new Set([22, 33]));
  } finally {
    lease.release();
  }
});

test("截图握手贯穿 attachment 身份，旧远程连接的 ready 不得释放新连接请求", async () => {
  const prepare: BrowserViewScreenshotSurfacePreparePayload[] = [];
  const release: BrowserViewScreenshotSurfaceReleasePayload[] = [];
  const coordinator = new DesktopBrowserScreenshotSurfaceCoordinator({
    sendPrepare: (_, payload) => {
      prepare.push(payload);
      return true;
    },
    sendRelease: (_, payload) => {
      release.push(payload);
    },
  });
  try {
    const pending = coordinator.prepare({
      requestId: "request",
      windowId: 1,
      workspaceKey: "scope",
      remoteSessionId: "new-attachment",
      sessionId: "chat",
      browserId: "browser",
      browserGeneration: 2,
      tabId: "tab",
      webContentsId: 12,
      viewport: { width: 640, height: 400 },
      signal: new AbortController().signal,
    });
    assert.equal(prepare[0]?.remoteSessionId, "new-attachment");
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    coordinator.handleReady({
      windowId: 1,
      senderWebContentsId: 11,
      payload: { ...prepare[0]!, remoteSessionId: "old-attachment", surfaceScale: 1 },
    });
    await Promise.resolve();
    assert.equal(settled, false);
    coordinator.handleReady({
      windowId: 1,
      senderWebContentsId: 11,
      payload: { ...prepare[0]!, surfaceScale: 1 },
    });
    const lease = await pending;
    lease.release();
    assert.equal(release[0]?.remoteSessionId, "new-attachment");
  } finally {
    coordinator.dispose();
  }
});
