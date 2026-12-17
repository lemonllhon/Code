/* 自建远控网关鉴权边界、配对协议、在线探测与 SQLite 持久化重启恢复回归测试。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodeRemoteControlBridgeFrame, encodeRemoteControlBridgeFrame } from "@lcode/shared";
import { createSelfHostedRelayServer, generateToken, sha256Base64url } from "./index.js";
import {
  openRelayTestWs,
  TEST_RELAY_ACCESS_KEY,
  TEST_RELAY_HOST_TOKEN,
} from "./remoteRelayTestHelpers.js";

test("自建网关强制 REMOTE_ACCESS_KEY Fail-Closed，且 Relay-Only 模式隐藏官网下载页", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-relay-auth-"));

  assert.throws(() =>
    createSelfHostedRelayServer({
      accessKey: "short-key",
      dataDir: dir,
      publicDir: null,
      serverVersion: "6.6.20",
      autoUpdate: false,
    }),
  );

  const server = createSelfHostedRelayServer({
    accessKey: TEST_RELAY_ACCESS_KEY,
    dataDir: dir,
    publicDir: null,
    serverVersion: "6.6.20",
    autoUpdate: false,
  });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { port } = await server.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;

  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/api/health`, { method: "POST" })).status, 401);
  assert.equal(
    (
      await fetch(`${base}/api/health`, {
        method: "POST",
        headers: { "x-lcode-remote-access-key": "wrong-" + TEST_RELAY_ACCESS_KEY },
      })
    ).status,
    401,
  );
  for (const adminPath of [
    "/api/admin/update/apply",
    "/api/admin/update/upload",
    "/api/admin/update/restart",
  ]) {
    assert.equal((await fetch(`${base}${adminPath}`, { method: "POST" })).status, 401);
  }
  await assert.rejects(
    openRelayTestWs(`ws://127.0.0.1:${port}/connect/host?roomId=room_auth_test`),
    /HTTP_401/,
  );

  const healthResp = await fetch(`${base}/api/health`, {
    method: "POST",
    headers: { "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY },
  });
  assert.equal(healthResp.status, 200);
  const health = (await healthResp.json()) as Record<string, unknown>;
  assert.equal(health.gatewayMode, "relay-only");
  assert.equal(health.selfHosted, true);
  assert.equal(health.serverVersion, "6.6.20");

  const rootResp = await fetch(`${base}/`);
  assert.equal(rootResp.status, 200);
  assert.ok((await rootResp.text()).includes("data-lcode-relay-root"));
  assert.equal((await fetch(`${base}/download`)).status, 404);
  assert.equal((await fetch(`${base}/remote`)).status, 404);
});

test("自建网关完整支持配对、双工帧转发、在线探测与 SQLite 持久化重启恢复", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-relay-persist-"));
  const publicDir = join(dir, "public");
  await mkdir(publicDir, { recursive: true });
  await writeFile(join(publicDir, "index.html"), "<html>v6.6.20</html>", "utf8");

  let server = createSelfHostedRelayServer({
    accessKey: TEST_RELAY_ACCESS_KEY,
    dataDir: dir,
    publicDir,
    serverVersion: "6.6.20",
    autoUpdate: false,
  });
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const { port } = await server.listen(0, "127.0.0.1");

  const roomId = "room_persist_e2e_01";
  const capability = generateToken();
  const host = await openRelayTestWs(`ws://127.0.0.1:${port}/connect/host?roomId=${roomId}`, {
    "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY,
    "x-lcode-host-token": TEST_RELAY_HOST_TOKEN,
  });
  host.ws.send(
    JSON.stringify({
      type: "room.create",
      proto: 1,
      roomId,
      capHash: sha256Base64url(capability),
      ttlMs: 300_000,
      multiDevice: true,
      persistentRoom: true,
      desktopName: "My Studio PC",
      devices: [],
    }),
  );
  const ready = await host.nextJson();
  assert.equal(ready.type, "room.ready");
  assert.equal(ready.persistentRoom, true);

  const statusResp = await fetch(`http://127.0.0.1:${port}/api/room-status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ roomIds: [roomId, "room_nonexistent_02"] }),
  });
  assert.deepEqual(await statusResp.json(), {
    ok: true,
    rooms: {
      [roomId]: { online: true },
      room_nonexistent_02: { online: false },
    },
  });

  const pair = await openRelayTestWs(
    `ws://127.0.0.1:${port}/ws/pair?roomId=${roomId}&auth=${encodeURIComponent(capability)}&deviceName=${encodeURIComponent("Lemon Phone")}`,
    { "user-agent": "Mozilla/5.0 (Android 15) LLink/3.0.7" },
  );
  const requested = await host.nextJson();
  assert.equal(requested.type, "pairing.requested");
  assert.equal(requested.deviceName, "Lemon Phone");
  assert.equal(requested.clientKind, "llink");

  host.ws.send(
    JSON.stringify({
      type: "pairing.accept",
      requestId: requested.requestId,
      deviceName: "Work LLink",
    }),
  );
  const phoneAccepted = await pair.nextJson();
  assert.equal(phoneAccepted.type, "pairing.accepted");
  const deviceCredential = String(phoneAccepted.deviceCredential);
  const deviceId = String(phoneAccepted.deviceId);
  const hostAccepted = await host.nextJson();
  assert.equal(hostAccepted.type, "pairing.accepted");
  await host.nextJson();

  const initBytes = new Uint8Array([1, 2, 3, 4]);
  host.ws.send(encodeRemoteControlBridgeFrame(deviceId, initBytes), { binary: true });

  const phoneData = await openRelayTestWs(
    `ws://127.0.0.1:${port}/ws?roomId=${roomId}&auth=${encodeURIComponent(deviceCredential)}`,
  );
  const phoneOpen = await phoneData.nextJson();
  assert.equal(phoneOpen.type, "bridge.open");
  assert.equal(phoneOpen.desktopName, "My Studio PC");
  assert.equal(phoneOpen.deviceName, "Work LLink");
  assert.deepEqual(await phoneData.nextBinary(), initBytes);
  assert.equal((await host.nextJson()).connected, true);

  phoneData.ws.send(new Uint8Array([9, 8, 7]), { binary: true });
  const fromPhone = decodeRemoteControlBridgeFrame(await host.nextBinary());
  assert.equal(fromPhone.deviceId, deviceId);
  assert.deepEqual(fromPhone.payload, new Uint8Array([9, 8, 7]));

  await server.close(true);
  server = createSelfHostedRelayServer({
    accessKey: TEST_RELAY_ACCESS_KEY,
    dataDir: dir,
    publicDir,
    serverVersion: "6.6.20",
    autoUpdate: false,
  });
  await server.listen(port, "127.0.0.1");

  await assert.rejects(
    openRelayTestWs(`ws://127.0.0.1:${port}/connect/host?roomId=${roomId}`, {
      "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY,
      "x-lcode-host-token": "x".repeat(43),
    }),
    /HTTP_401/,
  );

  const earlyPhone = await openRelayTestWs(
    `ws://127.0.0.1:${port}/ws?roomId=${roomId}&auth=${encodeURIComponent(deviceCredential)}`,
  );
  assert.equal((await earlyPhone.waitClose()).code, 1013);

  const resumedHost = await openRelayTestWs(
    `ws://127.0.0.1:${port}/connect/host?roomId=${roomId}`,
    {
      "x-lcode-remote-access-key": TEST_RELAY_ACCESS_KEY,
      "x-lcode-host-token": TEST_RELAY_HOST_TOKEN,
    },
  );
  resumedHost.ws.send(
    JSON.stringify({
      type: "room.create",
      proto: 1,
      roomId,
      capHash: sha256Base64url(generateToken()),
      ttlMs: 300_000,
      multiDevice: true,
      persistentRoom: true,
      devices: [
        {
          deviceId,
          credHash: String(hostAccepted.credHash),
          deviceName: "Work LLink",
          clientKind: "llink",
        },
      ],
    }),
  );
  assert.equal((await resumedHost.nextJson()).type, "room.ready");
  assert.equal((await resumedHost.nextJson()).type, "bridge.open");

  const resumedPhone = await openRelayTestWs(
    `ws://127.0.0.1:${port}/ws?roomId=${roomId}&auth=${encodeURIComponent(deviceCredential)}`,
  );
  const resumedOpen = await resumedPhone.nextJson();
  assert.equal(resumedOpen.type, "bridge.open");
  assert.equal(resumedOpen.resumed, true);
  resumedHost.ws.close();
  resumedPhone.ws.close();
});
