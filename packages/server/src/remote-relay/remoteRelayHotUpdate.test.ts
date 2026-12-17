/* 自建远控网关在线使用期间热更新测试：前端零断连热切 + N-1 分块防 404 + 后端变更空闲排空切换。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeRemoteControlBridgeFrame } from "@lcode/shared";
import { createSelfHostedRelayServer, generateToken, sha256Base64url, sha256Hex } from "./index.js";
import {
  buildRelayBundleArchive,
  openRelayTestWs,
  TEST_RELAY_ACCESS_KEY,
  TEST_RELAY_HOST_TOKEN,
} from "./remoteRelayTestHelpers.js";

test("在线使用期间更新：前端变更零断连热切并保留 N-1 分块，后端变更延迟至空闲排空再切换", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-relay-hotupdate-"));

  const serverCodeV1 = "console.log('relay-runtime-v1');";
  const serverCodeV2 = "console.log('relay-runtime-v2-changed');";
  const publicV0 = join(dir, "initial-public");
  await mkdir(join(publicV0, "assets"), { recursive: true });
  await writeFile(join(publicV0, "index.html"), "<html>web-6.6.20</html>", "utf8");
  await writeFile(join(publicV0, "assets", "old-chunk.js"), "export const v = 20;", "utf8");

  const bundleWebOnly = await buildRelayBundleArchive({
    rootDir: dir,
    version: "6.6.21",
    serverCode: serverCodeV1,
    indexHtml: "<html>web-6.6.21</html>",
    assets: { "new-chunk.js": "export const v = 21;" },
  });
  const bundleServerChange = await buildRelayBundleArchive({
    rootDir: dir,
    version: "6.7.0",
    serverCode: serverCodeV2,
    indexHtml: "<html>web-6.7.0</html>",
    assets: { "v7-chunk.js": "export const v = 70;" },
  });

  const reloadTargets: string[] = [];
  const server = createSelfHostedRelayServer({
    accessKey: TEST_RELAY_ACCESS_KEY,
    dataDir: join(dir, "data"),
    publicDir: publicV0,
    serverVersion: "6.6.20",
    serverRuntimeSha256: sha256Hex(serverCodeV1),
    feedOrigin: "https://code.lemon.vin",
    autoUpdate: false,
    idleDrainQuietMs: 60,
    onRequestReload: (target) => reloadTargets.push(target),
    fetcher: async (url) => {
      if (url.endsWith("/api/v1/releases/remote-relay/manifest")) {
        return new Response(
          JSON.stringify({
            ...bundleWebOnly.meta,
            bundleFileName: "lcode-remote-relay-v6.6.21.tar.gz",
            bundleSha256: bundleWebOnly.bundleSha256,
            bundleSize: bundleWebOnly.bundleSize,
            bundleUrl:
              "https://code.lemon.vin/api/v1/releases/download/v6.6.21/lcode-remote-relay-v6.6.21.tar.gz",
          }),
          { status: 200 },
        );
      }
      return new Response(bundleWebOnly.bytes, { status: 200 });
    },
  });
  const { port } = await server.listen(0, "127.0.0.1");
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${port}`;

  const roomId = "room_active_session";
  const cap = generateToken();
  const host = await openRelayTestWs(`ws://127.0.0.1:${port}/connect/host?roomId=${roomId}`, {
    "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY,
    "x-lcode-host-token": TEST_RELAY_HOST_TOKEN,
  });
  host.ws.send(
    JSON.stringify({
      type: "room.create",
      proto: 1,
      roomId,
      capHash: sha256Base64url(cap),
      ttlMs: 300_000,
      multiDevice: true,
      devices: [],
    }),
  );
  await host.nextJson();
  const pair = await openRelayTestWs(`ws://127.0.0.1:${port}/ws/pair?roomId=${roomId}&auth=${cap}`);
  const reqFrame = await host.nextJson();
  host.ws.send(JSON.stringify({ type: "pairing.accept", requestId: reqFrame.requestId }));
  const accepted = await pair.nextJson();
  await host.nextJson();
  await host.nextJson();
  const phone = await openRelayTestWs(
    `ws://127.0.0.1:${port}/ws?roomId=${roomId}&auth=${String(accepted.deviceCredential)}`,
  );
  await phone.nextJson();
  await host.nextJson();
  let phoneClosed = false;
  phone.ws.once("close", () => {
    phoneClosed = true;
  });

  // 1. 在线拉取 6.6.21（仅前端变化）：0 断连热切，同时保留 6.6.20 的 old-chunk.js
  const pullResp = await fetch(`${base}/api/admin/update/apply`, {
    method: "POST",
    headers: { "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY },
  });
  assert.equal(pullResp.status, 200);
  const pullBody = (await pullResp.json()) as { webAssetsVersion: string };
  assert.equal(pullBody.webAssetsVersion, "6.6.21");
  assert.equal(reloadTargets.length, 0);
  assert.equal(phoneClosed, false);
  assert.equal(await (await fetch(`${base}/p/${roomId}`)).text(), "<html>web-6.6.21</html>");
  assert.equal((await fetch(`${base}/assets/new-chunk.js`)).status, 200);
  assert.equal((await fetch(`${base}/assets/old-chunk.js`)).status, 200);
  assert.equal((await fetch(`${base}/assets/nonexistent.js`)).status, 404);

  // 2. 损坏 SHA-256 的桌面直推包被拒绝且不影响在线连接
  const badUpload = await fetch(`${base}/api/admin/update/upload`, {
    method: "POST",
    headers: {
      "content-type": "application/gzip",
      "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY,
      "x-lcode-bundle-sha256": "0".repeat(64),
    },
    body: bundleServerChange.bytes,
  });
  assert.equal(badUpload.status, 400);
  assert.equal(phoneClosed, false);

  // 3. 桌面直推 6.7.0（网关后端代码已变化）：因手机仍在线，进入 pending_idle 不切断当前手机连接
  const pushResp = await fetch(`${base}/api/admin/update/upload`, {
    method: "POST",
    headers: {
      "content-type": "application/gzip",
      "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY,
      "x-lcode-bundle-sha256": bundleServerChange.bundleSha256,
    },
    body: bundleServerChange.bytes,
  });
  assert.equal(pushResp.status, 200);
  const pushBody = (await pushResp.json()) as {
    update: { state: string; pendingRestartVersion: string | null };
  };
  assert.equal(pushBody.update.state, "pending_idle");
  assert.equal(pushBody.update.pendingRestartVersion, "6.7.0");
  assert.equal(reloadTargets.length, 0);
  assert.equal(phoneClosed, false);

  phone.ws.send(new Uint8Array([42]), { binary: true });
  assert.deepEqual(
    decodeRemoteControlBridgeFrame(await host.nextBinary()).payload,
    new Uint8Array([42]),
  );

  // 4. 手机退出连接 -> 空闲静默期满后自动触发 reload 到 6.7.0
  phone.ws.close();
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(reloadTargets, ["6.7.0"]);
  host.ws.close();
});
