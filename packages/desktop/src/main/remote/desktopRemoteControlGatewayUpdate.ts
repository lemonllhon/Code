/* 桌面端自建远控网关版本感知与一键更新执行器（在线触发拉取 / 本机经代理校验后离线直推 / 立即热重启）。 */
import { createHash } from "node:crypto";
import {
  isDefaultRemoteControlWorkerBaseUrl,
  LCODE_UPDATE_SERVICE_ORIGIN,
  LCODE_VERSION,
  normalizeRemoteControlWorkerBaseUrl,
  remoteControlGatewayUpdateSnapshotSchema,
  type RemoteControlConfig,
  type RemoteControlGatewayUpdateAction,
  type RemoteControlGatewayUpdateResult,
  type RemoteControlGatewayUpdateSnapshot,
  type RemoteControlTestResult,
} from "@lcode/shared";
import * as electronNamespace from "electron";
import semver from "semver";
import { resolveUpdaterNetworkFetch } from "../updates/autoUpdaterRuntimeDefaults.js";
import {
  buildFullDownloadChunks,
  DEFAULT_MIN_PARALLEL_FULL_BYTES,
  DEFAULT_RANGE_CHUNK_BYTES,
} from "../updates/parallelRangePlan.js";

const HEX_SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_RELAY_BUNDLE_BYTES = 64 * 1024 * 1024;
const RELAY_BUNDLE_RANGE_CONCURRENCY = 4;

export type GatewayHttpFetch = (
  url: string,
  init: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json?: () => Promise<unknown>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}>;

async function fetchRelayBundleBytes(
  feedFetch: GatewayHttpFetch,
  bundleUrl: string,
  bundleSize: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; status: number }> {
  if (bundleSize < DEFAULT_MIN_PARALLEL_FULL_BYTES || bundleSize <= DEFAULT_RANGE_CHUNK_BYTES) {
    const resp = await feedFetch(bundleUrl, {
      method: "GET",
      signal: AbortSignal.timeout(120_000),
    });
    if (!resp.ok || typeof resp.arrayBuffer !== "function") {
      return { ok: false, status: resp.status };
    }
    return { ok: true, bytes: Buffer.from(await resp.arrayBuffer()) };
  }

  const chunks = buildFullDownloadChunks(bundleSize, DEFAULT_RANGE_CHUNK_BYTES);
  const first = chunks[0]!;
  const firstEnd = first.endExclusive - 1;
  const probe = await feedFetch(bundleUrl, {
    method: "GET",
    headers: { Range: `bytes=0-${firstEnd}` },
    signal: AbortSignal.timeout(120_000),
  });
  if (!probe.ok || typeof probe.arrayBuffer !== "function") {
    return { ok: false, status: probe.status };
  }
  if (probe.status === 200) {
    return { ok: true, bytes: Buffer.from(await probe.arrayBuffer()) };
  }
  const expectedRange = `bytes 0-${firstEnd}/${bundleSize}`;
  if (probe.status !== 206 || probe.headers?.get("content-range") !== expectedRange) {
    return { ok: false, status: probe.status };
  }

  const target = Buffer.allocUnsafe(bundleSize);
  const firstBuf = Buffer.from(await probe.arrayBuffer());
  if (firstBuf.byteLength !== first.endExclusive) {
    return { ok: false, status: 206 };
  }
  firstBuf.copy(target, 0);

  let nextIdx = 1;
  const workerCount = Math.min(RELAY_BUNDLE_RANGE_CONCURRENCY, chunks.length - 1);
  let failedStatus: number | null = null;
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < chunks.length && failedStatus === null) {
        const chunk = chunks[nextIdx]!;
        nextIdx += 1;
        const endInclusive = chunk.endExclusive - 1;
        const partResp = await feedFetch(bundleUrl, {
          method: "GET",
          headers: { Range: `bytes=${chunk.start}-${endInclusive}` },
          signal: AbortSignal.timeout(120_000),
        });
        const expectedPartRange = `bytes ${chunk.start}-${endInclusive}/${bundleSize}`;
        if (
          partResp.status !== 206 ||
          partResp.headers?.get("content-range") !== expectedPartRange ||
          typeof partResp.arrayBuffer !== "function"
        ) {
          failedStatus = partResp.status;
          return;
        }
        const partBuf = Buffer.from(await partResp.arrayBuffer());
        if (partBuf.byteLength !== chunk.endExclusive - chunk.start) {
          failedStatus = 206;
          return;
        }
        partBuf.copy(target, chunk.start);
      }
    }),
  );
  if (failedStatus !== null) {
    return { ok: false, status: failedStatus };
  }
  return { ok: true, bytes: target };
}

export function isSelfHostedGatewayOutdated(params: {
  selfHosted: boolean;
  serverVersion?: string;
  webAssetsVersion?: string;
  desktopVersion?: string;
}): boolean {
  if (!params.selfHosted) return false;
  const target = semver.valid(params.desktopVersion ?? LCODE_VERSION);
  if (!target) return false;
  const serverValid = params.serverVersion ? semver.valid(params.serverVersion) : null;
  const webValid = params.webAssetsVersion ? semver.valid(params.webAssetsVersion) : null;
  if (serverValid && semver.lt(serverValid, target)) return true;
  if (webValid && semver.lt(webValid, target)) return true;
  return false;
}

function parseOptionalUpdateSnapshot(raw: unknown): RemoteControlGatewayUpdateSnapshot | undefined {
  const parsed = remoteControlGatewayUpdateSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function buildEnrichedHealthTestResult(params: {
  latencyMs: number;
  managedService: boolean;
  body: unknown;
  desktopVersion?: string;
}): RemoteControlTestResult {
  const desktopVersion = params.desktopVersion ?? LCODE_VERSION;
  if (typeof params.body !== "object" || params.body === null || Array.isArray(params.body)) {
    return { success: true, latencyMs: params.latencyMs, desktopVersion };
  }
  const obj = params.body as Record<string, unknown>;
  const gatewayMode =
    obj.gatewayMode === "official" || obj.gatewayMode === "relay-only"
      ? obj.gatewayMode
      : undefined;
  const selfHosted = typeof obj.selfHosted === "boolean" ? obj.selfHosted : !params.managedService;
  const serverVersion =
    typeof obj.serverVersion === "string" && obj.serverVersion.trim()
      ? obj.serverVersion.trim()
      : undefined;
  const webAssetsVersion =
    typeof obj.webAssetsVersion === "string" && obj.webAssetsVersion.trim()
      ? obj.webAssetsVersion.trim()
      : undefined;
  const proto =
    typeof obj.proto === "number" && Number.isInteger(obj.proto) && obj.proto > 0
      ? obj.proto
      : undefined;
  const activeBridges =
    typeof obj.activeBridges === "number" &&
    Number.isInteger(obj.activeBridges) &&
    obj.activeBridges >= 0
      ? obj.activeBridges
      : undefined;
  const update = parseOptionalUpdateSnapshot(obj.update);
  const outdated = isSelfHostedGatewayOutdated({
    selfHosted,
    serverVersion,
    webAssetsVersion,
    desktopVersion,
  });

  return {
    success: true,
    latencyMs: params.latencyMs,
    ...(gatewayMode ? { gatewayMode } : {}),
    selfHosted,
    ...(serverVersion ? { serverVersion } : {}),
    ...(webAssetsVersion ? { webAssetsVersion } : {}),
    desktopVersion,
    outdated,
    ...(proto !== undefined ? { proto } : {}),
    ...(activeBridges !== undefined ? { activeBridges } : {}),
    ...(update ? { update } : {}),
  };
}

export async function executeRemoteControlGatewayUpdate(params: {
  action: RemoteControlGatewayUpdateAction;
  config: RemoteControlConfig;
  accessKey: string | null;
  updateFeedOrigin?: string;
  desktopVersion?: string;
  fetchGateway?: GatewayHttpFetch;
  fetchReleaseFeed?: GatewayHttpFetch;
}): Promise<RemoteControlGatewayUpdateResult> {
  const desktopVersion = params.desktopVersion ?? LCODE_VERSION;
  const base = normalizeRemoteControlWorkerBaseUrl(params.config.workerBaseUrl);
  if (!base) {
    return { success: false, error: "WORKER_BASE_URL_INVALID", desktopVersion };
  }
  if (isDefaultRemoteControlWorkerBaseUrl(base) && !params.accessKey) {
    return { success: false, error: "MANAGED_SERVICE_NOT_SELF_HOSTED", desktopVersion };
  }
  if (!params.accessKey) {
    return { success: false, error: "ACCESS_KEY_MISSING", desktopVersion };
  }

  const gatewayFetch: GatewayHttpFetch =
    params.fetchGateway ?? ((url, init) => fetch(url, { ...init, redirect: "error" }));
  const feedFetch: GatewayHttpFetch =
    params.fetchReleaseFeed ??
    resolveUpdaterNetworkFetch(electronNamespace, (url, init) => fetch(url, init));
  const feedOrigin = (params.updateFeedOrigin ?? LCODE_UPDATE_SERVICE_ORIGIN).replace(/\/+$/u, "");

  try {
    let response: Awaited<ReturnType<GatewayHttpFetch>>;
    if (params.action === "pull") {
      response = await gatewayFetch(`${base}/api/admin/update/apply`, {
        method: "POST",
        headers: { "x-lcode-remote-access-key": params.accessKey },
        signal: AbortSignal.timeout(120_000),
      });
    } else if (params.action === "restart") {
      response = await gatewayFetch(`${base}/api/admin/update/restart`, {
        method: "POST",
        headers: { "x-lcode-remote-access-key": params.accessKey },
        signal: AbortSignal.timeout(15_000),
      });
    } else {
      const manifestResp = await feedFetch(`${feedOrigin}/api/v1/releases/remote-relay/manifest`, {
        method: "GET",
        signal: AbortSignal.timeout(20_000),
      });
      if (!manifestResp.ok || typeof manifestResp.json !== "function") {
        return {
          success: false,
          error: `FEED_MANIFEST_HTTP_${manifestResp.status}`,
          desktopVersion,
        };
      }
      const rawManifest = (await manifestResp.json()) as Record<string, unknown>;
      const bundleSha256 =
        typeof rawManifest.bundleSha256 === "string"
          ? rawManifest.bundleSha256.trim().toLowerCase()
          : "";
      const bundleSize = typeof rawManifest.bundleSize === "number" ? rawManifest.bundleSize : 0;
      const version = typeof rawManifest.version === "string" ? rawManifest.version.trim() : "";
      const bundleFileName =
        typeof rawManifest.bundleFileName === "string" ? rawManifest.bundleFileName.trim() : "";
      if (
        rawManifest.schemaVersion !== 1 ||
        !version ||
        !bundleFileName ||
        !HEX_SHA256_PATTERN.test(bundleSha256) ||
        !Number.isInteger(bundleSize) ||
        bundleSize <= 0 ||
        bundleSize > MAX_RELAY_BUNDLE_BYTES
      ) {
        return { success: false, error: "FEED_MANIFEST_INVALID", desktopVersion };
      }
      const bundleUrl =
        typeof rawManifest.bundleUrl === "string" && rawManifest.bundleUrl.trim()
          ? new URL(rawManifest.bundleUrl, feedOrigin).toString()
          : `${feedOrigin}/api/v1/releases/download/v${version}/${bundleFileName}`;

      const fetchedBundle = await fetchRelayBundleBytes(feedFetch, bundleUrl, bundleSize);
      if (!fetchedBundle.ok) {
        return {
          success: false,
          error: `FEED_BUNDLE_HTTP_${fetchedBundle.status}`,
          desktopVersion,
        };
      }
      const bytes = fetchedBundle.bytes;
      if (bytes.byteLength !== bundleSize) {
        return { success: false, error: "FEED_BUNDLE_SIZE_MISMATCH", desktopVersion };
      }
      const actualSha256 = createHash("sha256").update(bytes).digest("hex");
      if (actualSha256 !== bundleSha256) {
        return { success: false, error: "FEED_BUNDLE_SHA256_MISMATCH", desktopVersion };
      }

      response = await gatewayFetch(`${base}/api/admin/update/upload`, {
        method: "POST",
        headers: {
          "content-type": "application/gzip",
          "x-lcode-remote-access-key": params.accessKey,
          "x-lcode-bundle-sha256": actualSha256,
        },
        body: bytes,
        signal: AbortSignal.timeout(120_000),
      });
    }

    if (response.status === 401) {
      return { success: false, error: "AUTH_REJECTED", desktopVersion };
    }
    if (response.status === 404) {
      return { success: false, error: "GATEWAY_UPDATE_NOT_SUPPORTED", desktopVersion };
    }
    const payload =
      typeof response.json === "function" ? await response.json().catch(() => null) : null;
    const obj =
      typeof payload === "object" && payload !== null && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    const serverVersion = typeof obj.serverVersion === "string" ? obj.serverVersion : undefined;
    const webAssetsVersion =
      typeof obj.webAssetsVersion === "string" ? obj.webAssetsVersion : undefined;
    const update = parseOptionalUpdateSnapshot(obj.update);
    if (!response.ok || obj.ok === false) {
      const errCode = typeof obj.error === "string" ? obj.error : `HTTP_${response.status}`;
      return {
        success: false,
        error: errCode,
        ...(serverVersion ? { serverVersion } : {}),
        ...(webAssetsVersion ? { webAssetsVersion } : {}),
        desktopVersion,
        ...(update ? { update } : {}),
      };
    }
    return {
      success: true,
      ...(serverVersion ? { serverVersion } : {}),
      ...(webAssetsVersion ? { webAssetsVersion } : {}),
      desktopVersion,
      outdated: isSelfHostedGatewayOutdated({
        selfHosted: true,
        serverVersion,
        webAssetsVersion,
        desktopVersion,
      }),
      ...(update ? { update } : {}),
    };
  } catch (err) {
    return {
      success: false,
      error: `NETWORK:${err instanceof Error ? err.message : String(err)}`,
      desktopVersion,
    };
  }
}
