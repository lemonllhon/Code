/* 自建远控网关确定性更新包 (.tar.gz) 安全校验与解包器：校验 SHA-256、限制解压体积并拒绝符号链接与路径穿越。 */
import { chmod, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { isValidSemver, sha256Hex } from "./relayCrypto.js";
import {
  MAX_EXTRACTED_BUNDLE_BYTES,
  MAX_UPLOAD_BUNDLE_BYTES,
  PROTO_VERSION,
  type RelayBundleMeta,
} from "./relayTypes.js";

const decompressGzip = promisify(gunzip);
const HEX_SHA256_PATTERN = /^[a-f0-9]{64}$/;

function readTarField(header: Buffer, start: number, end: number): string {
  return header.subarray(start, end).toString("utf8").replace(/\0.*$/su, "");
}

function validateSafeRelativeArchivePath(entryPath: string): string {
  const normalized = entryPath.replace(/\/+$/u, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("\\") ||
    normalized.includes("\0") ||
    /^[A-Za-z]:/u.test(normalized)
  ) {
    throw new Error(`Unsafe archive member path: ${entryPath}`);
  }
  const segments = normalized.split("/");
  if (segments.some((part) => !part || part === "." || part === "..")) {
    throw new Error(`Invalid archive member segments: ${entryPath}`);
  }
  return segments.join("/");
}

export function parseRelayBundleMeta(rawJson: string): RelayBundleMeta {
  const parsed: unknown = JSON.parse(rawJson);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Invalid bundle-meta.json root");
  }
  const candidate = parsed as Record<string, unknown>;
  if (candidate.schemaVersion !== 1) {
    throw new Error(`Unsupported relay bundle schemaVersion: ${String(candidate.schemaVersion)}`);
  }
  if (typeof candidate.version !== "string" || !isValidSemver(candidate.version)) {
    throw new Error(`Invalid relay bundle version: ${String(candidate.version)}`);
  }
  if (candidate.proto !== PROTO_VERSION) {
    throw new Error(`Incompatible relay protocol version: ${String(candidate.proto)}`);
  }
  if (
    typeof candidate.serverRuntimeSha256 !== "string" ||
    !HEX_SHA256_PATTERN.test(candidate.serverRuntimeSha256)
  ) {
    throw new Error("Invalid bundle serverRuntimeSha256");
  }
  if (
    typeof candidate.webAssetsSha256 !== "string" ||
    !HEX_SHA256_PATTERN.test(candidate.webAssetsSha256)
  ) {
    throw new Error("Invalid bundle webAssetsSha256");
  }
  return {
    schemaVersion: 1,
    version: candidate.version.trim().replace(/^v/u, ""),
    proto: PROTO_VERSION,
    serverRuntimeSha256: candidate.serverRuntimeSha256,
    webAssetsSha256: candidate.webAssetsSha256,
  };
}

/**
 * 校验并解包自建远控网关 .tar.gz 发行包到目标空目录，随后核验必选文件及 serverRuntimeSha256 一致性。
 */
export async function extractAndVerifyRelayBundle(options: {
  compressedBytes: Uint8Array;
  expectedSha256?: string;
  destinationDir: string;
}): Promise<{ meta: RelayBundleMeta; bundleSha256: string }> {
  const { compressedBytes, expectedSha256, destinationDir } = options;
  if (compressedBytes.byteLength === 0 || compressedBytes.byteLength > MAX_UPLOAD_BUNDLE_BYTES) {
    throw new Error(`Relay bundle size out of bounds: ${compressedBytes.byteLength}`);
  }
  const actualBundleSha256 = sha256Hex(compressedBytes);
  if (expectedSha256) {
    const normalizedExpected = expectedSha256.trim().toLowerCase();
    if (!HEX_SHA256_PATTERN.test(normalizedExpected) || actualBundleSha256 !== normalizedExpected) {
      throw new Error(
        `Relay bundle SHA-256 mismatch: expected ${normalizedExpected}, got ${actualBundleSha256}`,
      );
    }
  }

  const tarBuffer = await decompressGzip(compressedBytes, {
    maxOutputLength: MAX_EXTRACTED_BUNDLE_BYTES,
  });
  const rootResolved = resolve(destinationDir);
  await mkdir(rootResolved, { recursive: true });

  let totalExtractedBytes = 0;
  for (let offset = 0; offset < tarBuffer.length; ) {
    const header = tarBuffer.subarray(offset, offset + 512);
    if (header.length !== 512) {
      throw new Error("Truncated relay tar archive header");
    }
    if (header.every((byte) => byte === 0)) {
      break;
    }
    const prefix = readTarField(header, 345, 500);
    const name = readTarField(header, 0, 100);
    const joinedName = [prefix, name].filter(Boolean).join("/");
    const typeFlag = header[156];
    const sizeOctal = readTarField(header, 124, 136).trim();
    const size = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tarBuffer.length) {
      throw new Error(`Invalid tar entry size for ${joinedName}`);
    }

    // 仅允许普通文件 (0 / '0'=48) 与目录 ('5'=53)，严禁符号链接 ('2'=50)、硬链接 ('1'=49) 或特殊设备。
    if (typeFlag === 53) {
      const safeRel = validateSafeRelativeArchivePath(joinedName);
      const dirTarget = resolve(rootResolved, safeRel);
      const relCheck = relative(rootResolved, dirTarget);
      if (!relCheck || relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) {
        throw new Error(`Directory escapes extraction root: ${joinedName}`);
      }
      await mkdir(dirTarget, { recursive: true });
    } else if (typeFlag === 0 || typeFlag === 48) {
      totalExtractedBytes += size;
      if (totalExtractedBytes > MAX_EXTRACTED_BUNDLE_BYTES) {
        throw new Error("Extracted relay bundle exceeds maximum byte budget");
      }
      const safeRel = validateSafeRelativeArchivePath(joinedName);
      const fileTarget = resolve(rootResolved, safeRel);
      const relCheck = relative(rootResolved, fileTarget);
      if (!relCheck || relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) {
        throw new Error(`File escapes extraction root: ${joinedName}`);
      }
      await mkdir(dirname(fileTarget), { recursive: true });
      const content = tarBuffer.subarray(offset + 512, offset + 512 + size);
      await writeFile(fileTarget, content);
      const modeOctal = readTarField(header, 100, 108).trim();
      const parsedMode = modeOctal ? Number.parseInt(modeOctal, 8) : 0o644;
      if ((parsedMode & 0o111) !== 0) {
        await chmod(fileTarget, 0o755);
      }
    } else {
      throw new Error(`Disallowed tar entry typeFlag ${String(typeFlag)} for ${joinedName}`);
    }

    offset += 512 + Math.ceil(size / 512) * 512;
  }

  const metaRaw = await readFile(resolve(rootResolved, "bundle-meta.json"), "utf8");
  const meta = parseRelayBundleMeta(metaRaw);
  const serverRuntimePath = resolve(rootResolved, "server", "relay-server.cjs");
  const serverRuntimeBytes = await readFile(serverRuntimePath);
  if (sha256Hex(serverRuntimeBytes) !== meta.serverRuntimeSha256) {
    throw new Error("Extracted server/relay-server.cjs SHA-256 does not match bundle-meta.json");
  }
  const indexStat = await lstat(resolve(rootResolved, "public", "index.html"));
  if (!indexStat.isFile() || indexStat.size === 0) {
    throw new Error("Extracted public/index.html is missing or empty");
  }
  return { meta, bundleSha256: actualBundleSha256 };
}
