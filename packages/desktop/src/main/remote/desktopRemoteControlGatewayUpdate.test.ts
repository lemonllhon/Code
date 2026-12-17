/* 桌面端自建远控网关版本比对、在线拉取更新、离线直推校验与立即重启切换测试。 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  buildEnrichedHealthTestResult,
  executeRemoteControlGatewayUpdate,
  isSelfHostedGatewayOutdated,
} from "./desktopRemoteControlGatewayUpdate.js";

const BASE_SELF_HOSTED_CONFIG = {
  enabled: true,
  workerBaseUrl: "https://relay.example.invalid",
  hasAccessKey: true,
  pairingTtlMs: 300_000,
  allowNewDevices: true,
  idleDisconnectMs: 0,
};

const VALID_KEY = "desktop-test-access-key-at-least-32-chars";

test("isSelfHostedGatewayOutdated 与 buildEnrichedHealthTestResult 准确识别版本落后与待空闲重启", () => {
  assert.equal(
    isSelfHostedGatewayOutdated({
      selfHosted: false,
      serverVersion: "6.6.10",
      desktopVersion: "6.6.20",
    }),
    false,
    "官方托管节点不提示自建升级",
  );
  assert.equal(
    isSelfHostedGatewayOutdated({
      selfHosted: true,
      serverVersion: "6.6.19",
      webAssetsVersion: "6.6.20",
      desktopVersion: "6.6.20",
    }),
    true,
  );
  assert.equal(
    isSelfHostedGatewayOutdated({
      selfHosted: true,
      serverVersion: "6.6.20",
      webAssetsVersion: "6.6.20",
      desktopVersion: "6.6.20",
    }),
    false,
  );

  const enriched = buildEnrichedHealthTestResult({
    latencyMs: 18,
    managedService: false,
    desktopVersion: "6.6.20",
    body: {
      ok: true,
      authMode: "access-key",
      gatewayMode: "relay-only",
      selfHosted: true,
      serverVersion: "6.6.19",
      webAssetsVersion: "6.6.20",
      proto: 1,
      activeBridges: 2,
      update: {
        supported: true,
        autoUpdate: true,
        feedOrigin: "https://code.lemon.vin",
        state: "pending_idle",
        targetVersion: null,
        pendingRestartVersion: "6.6.20",
        lastCheckedAt: 1797480000000,
        lastError: null,
      },
    },
  });
  assert.equal(enriched.success, true);
  assert.equal(enriched.outdated, true);
  assert.equal(enriched.activeBridges, 2);
  assert.equal(enriched.update?.pendingRestartVersion, "6.6.20");
});

test("executeRemoteControlGatewayUpdate 支持 pull/restart 及带本地 SHA-256 校验的离线 push 上传", async () => {
  // 1. 官方默认地址无接入 Key 时禁止执行自建管理命令
  const deniedManaged = await executeRemoteControlGatewayUpdate({
    action: "pull",
    config: {
      ...BASE_SELF_HOSTED_CONFIG,
      workerBaseUrl: "https://code.lemon.vin",
      hasAccessKey: false,
    },
    accessKey: null,
    desktopVersion: "6.6.20",
  });
  assert.equal(deniedManaged.success, false);
  assert.equal(deniedManaged.error, "MANAGED_SERVICE_NOT_SELF_HOSTED");

  // 2. 在线拉取更新 (pull) 透传 x-lcode-remote-access-key
  const gatewayCalls: Array<{ url: string; headers: Record<string, string>; bodyLen: number }> = [];
  const pullRes = await executeRemoteControlGatewayUpdate({
    action: "pull",
    config: BASE_SELF_HOSTED_CONFIG,
    accessKey: VALID_KEY,
    desktopVersion: "6.6.20",
    fetchGateway: async (url, init) => {
      gatewayCalls.push({
        url,
        headers: init.headers as Record<string, string>,
        bodyLen: 0,
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          serverVersion: "6.6.20",
          webAssetsVersion: "6.6.20",
        }),
      };
    },
  });
  assert.equal(pullRes.success, true);
  assert.equal(pullRes.outdated, false);
  assert.equal(gatewayCalls[0]?.url, "https://relay.example.invalid/api/admin/update/apply");
  assert.equal(gatewayCalls[0]?.headers["x-lcode-remote-access-key"], VALID_KEY);

  // 3. 本机直推更新包 (push)：下载包 SHA-256 失配时在上传前立即阻断
  const fakeBundleBytes = Buffer.from("verified-relay-tar-gzip-bytes", "utf8");
  const validSha256 = createHash("sha256").update(fakeBundleBytes).digest("hex");

  const tamperedPush = await executeRemoteControlGatewayUpdate({
    action: "push",
    config: BASE_SELF_HOSTED_CONFIG,
    accessKey: VALID_KEY,
    updateFeedOrigin: "https://code.lemon.vin",
    desktopVersion: "6.6.20",
    fetchReleaseFeed: async (url) => {
      if (url.endsWith("/manifest")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schemaVersion: 1,
            version: "6.6.20",
            proto: 1,
            bundleFileName: "lcode-remote-relay-v6.6.20.tar.gz",
            bundleSha256: "f".repeat(64),
            bundleSize: fakeBundleBytes.byteLength,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          fakeBundleBytes.buffer.slice(
            fakeBundleBytes.byteOffset,
            fakeBundleBytes.byteOffset + fakeBundleBytes.byteLength,
          ),
      };
    },
    fetchGateway: async () => {
      assert.fail("篡改包绝不能上传至用户自建服务器");
    },
  });
  assert.equal(tamperedPush.success, false);
  assert.equal(tamperedPush.error, "FEED_BUNDLE_SHA256_MISMATCH");

  // 4. 本机直推更新包 (push)：SHA-256 校验通过后携带 x-lcode-bundle-sha256 上传至自建服务器
  let uploadedShaHeader = "";
  let uploadedLength = 0;
  const okPush = await executeRemoteControlGatewayUpdate({
    action: "push",
    config: BASE_SELF_HOSTED_CONFIG,
    accessKey: VALID_KEY,
    updateFeedOrigin: "https://code.lemon.vin",
    desktopVersion: "6.6.20",
    fetchReleaseFeed: async (url) => {
      if (url.endsWith("/manifest")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schemaVersion: 1,
            version: "6.6.20",
            proto: 1,
            bundleFileName: "lcode-remote-relay-v6.6.20.tar.gz",
            bundleSha256: validSha256,
            bundleSize: fakeBundleBytes.byteLength,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          fakeBundleBytes.buffer.slice(
            fakeBundleBytes.byteOffset,
            fakeBundleBytes.byteOffset + fakeBundleBytes.byteLength,
          ),
      };
    },
    fetchGateway: async (url, init) => {
      assert.equal(url, "https://relay.example.invalid/api/admin/update/upload");
      const headers = init.headers as Record<string, string>;
      assert.equal(headers["x-lcode-remote-access-key"], VALID_KEY);
      uploadedShaHeader = headers["x-lcode-bundle-sha256"] ?? "";
      uploadedLength = (init.body as Buffer).byteLength;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          serverVersion: "6.6.19",
          webAssetsVersion: "6.6.20",
          update: {
            supported: true,
            autoUpdate: true,
            feedOrigin: "https://code.lemon.vin",
            state: "pending_idle",
            targetVersion: null,
            pendingRestartVersion: "6.6.20",
            lastCheckedAt: null,
            lastError: null,
          },
        }),
      };
    },
  });
  assert.equal(okPush.success, true);
  assert.equal(uploadedShaHeader, validSha256);
  assert.equal(uploadedLength, fakeBundleBytes.byteLength);
  assert.equal(okPush.update?.pendingRestartVersion, "6.6.20");
});
