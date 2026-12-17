/* 自建远控网关更新清单校验、current.json 指针原子提交与历史版本目录清理工具。 */
import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isValidSemver } from "./relayCrypto.js";
import {
  DEFAULT_RELAY_UPDATE_ORIGIN,
  MAX_UPLOAD_BUNDLE_BYTES,
  PROTO_VERSION,
  type RelayBundleMeta,
  type RelayReleaseManifest,
} from "./relayTypes.js";

const HEX_SHA256_PATTERN = /^[a-f0-9]{64}$/;

export interface RelayCurrentReleasePointer {
  version: string;
  previousVersion: string | null;
  serverRuntimeSha256: string;
  webAssetsSha256: string;
  updatedAt: number;
}

export interface RelayFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export function normalizeRelayFeedOrigin(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim() || DEFAULT_RELAY_UPDATE_ORIGIN;
  return new URL(trimmed).origin;
}

export function validateRelayReleaseManifest(
  raw: unknown,
  feedOrigin: string,
): RelayReleaseManifest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid remote-relay manifest payload");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || obj.proto !== PROTO_VERSION) {
    throw new Error("Incompatible remote-relay manifest schema or protocol");
  }
  if (typeof obj.version !== "string" || !isValidSemver(obj.version)) {
    throw new Error("Invalid remote-relay manifest version");
  }
  if (
    typeof obj.bundleFileName !== "string" ||
    !/^lcode-remote-relay-v[0-9A-Za-z.-]+\.tar\.gz$/u.test(obj.bundleFileName)
  ) {
    throw new Error("Invalid remote-relay manifest bundleFileName");
  }
  if (typeof obj.bundleSha256 !== "string" || !HEX_SHA256_PATTERN.test(obj.bundleSha256)) {
    throw new Error("Invalid remote-relay manifest bundleSha256");
  }
  if (
    typeof obj.bundleSize !== "number" ||
    !Number.isInteger(obj.bundleSize) ||
    obj.bundleSize <= 0 ||
    obj.bundleSize > MAX_UPLOAD_BUNDLE_BYTES
  ) {
    throw new Error("Invalid remote-relay manifest bundleSize");
  }
  if (
    typeof obj.serverRuntimeSha256 !== "string" ||
    !HEX_SHA256_PATTERN.test(obj.serverRuntimeSha256) ||
    typeof obj.webAssetsSha256 !== "string" ||
    !HEX_SHA256_PATTERN.test(obj.webAssetsSha256)
  ) {
    throw new Error("Invalid remote-relay manifest component digests");
  }
  const cleanVersion = obj.version.trim().replace(/^v/u, "");
  const resolvedBundleUrl =
    typeof obj.bundleUrl === "string" && obj.bundleUrl.trim()
      ? new URL(obj.bundleUrl, feedOrigin).toString()
      : `${feedOrigin}/api/v1/releases/download/v${cleanVersion}/${obj.bundleFileName}`;
  return {
    schemaVersion: 1,
    version: cleanVersion,
    proto: PROTO_VERSION,
    bundleFileName: obj.bundleFileName,
    bundleSha256: obj.bundleSha256,
    bundleSize: obj.bundleSize,
    serverRuntimeSha256: obj.serverRuntimeSha256,
    webAssetsSha256: obj.webAssetsSha256,
    bundleUrl: resolvedBundleUrl,
  };
}

export async function writeRelayReleasePointerAtomically(params: {
  pointerPath: string;
  runningServerVersion: string;
  meta: RelayBundleMeta;
  updatedAt: number;
}): Promise<string | null> {
  const { pointerPath, runningServerVersion, meta, updatedAt } = params;
  let previousPointerVersion: string | null = null;
  try {
    const prevRaw = JSON.parse(await readFile(pointerPath, "utf8")) as { version?: unknown };
    if (typeof prevRaw.version === "string" && prevRaw.version !== meta.version) {
      previousPointerVersion = prevRaw.version;
    }
  } catch (readErr) {
    void readErr;
    previousPointerVersion = runningServerVersion !== meta.version ? runningServerVersion : null;
  }

  const pointer: RelayCurrentReleasePointer = {
    version: meta.version,
    previousVersion: previousPointerVersion,
    serverRuntimeSha256: meta.serverRuntimeSha256,
    webAssetsSha256: meta.webAssetsSha256,
    updatedAt,
  };
  const tempPointer = `${pointerPath}.tmp-${randomUUID()}`;
  await writeFile(tempPointer, JSON.stringify(pointer, null, 2), "utf8");
  await rename(tempPointer, pointerPath);
  return previousPointerVersion;
}

export async function pruneOldRelayReleaseDirectories(params: {
  releasesDir: string;
  latestVersion: string;
  runningServerVersion: string;
  retainedWebVersions: string[];
  previousPointerVersion: string | null;
}): Promise<void> {
  const keep = new Set<string>([
    `v${params.latestVersion}`,
    `v${params.runningServerVersion}`,
    ...params.retainedWebVersions.map((v) => `v${v}`),
    ...(params.previousPointerVersion ? [`v${params.previousPointerVersion}`] : []),
  ]);
  try {
    const entries = await readdir(params.releasesDir);
    for (const name of entries) {
      if (!name.startsWith("v") || keep.has(name)) continue;
      const candidate = join(params.releasesDir, name);
      const info = await lstat(candidate).catch(() => null);
      if (info?.isDirectory()) {
        await rm(candidate, { recursive: true, force: true });
      }
    }
  } catch (pruneErr) {
    void pruneErr;
  }
}
