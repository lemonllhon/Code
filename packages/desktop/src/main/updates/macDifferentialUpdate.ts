import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import {
  computeOperations,
  OperationKind,
} from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";
import semver from "semver";
import { logger } from "../telemetry/logger.js";
import {
  downloadVerifiedUpdateArtifact,
  type UpdateArtifactFetch,
} from "./verifiedUpdateArtifact.js";

const decompress = promisify(gunzip);
const MAX_MAP_BYTES = 4 * 1024 ** 2;
const MAX_MAP_OUTPUT_BYTES = 16 * 1024 ** 2;
const MAX_RANGE_REQUESTS = 256;
type BlockMap = Parameters<typeof computeOperations>[0];
type MacDownloadOptions = Omit<Parameters<typeof downloadVerifiedUpdateArtifact>[0], "fetcher"> & {
  installedVersion: string;
  targetVersion: string;
  fetcher: (url: string, options: RequestInit) => Promise<Response>;
};

class MacDifferentialDownloadError extends Error {}

async function readBlockMap(
  url: URL,
  expectedSize: number,
  source: "installed" | "target",
  { fetcher, signal }: MacDownloadOptions,
): Promise<BlockMap> {
  const response = await fetcher(url.href, { signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new MacDifferentialDownloadError(
      `${source} blockmap unavailable (HTTP ${response.status})`,
    );
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_MAP_BYTES) {
      throw new MacDifferentialDownloadError(`${source} blockmap exceeds size limit`);
    }
    chunks.push(chunk);
  }
  const json = await decompress(Buffer.concat(chunks), { maxOutputLength: MAX_MAP_OUTPUT_BYTES });
  const map = JSON.parse(json.toString("utf8")) as BlockMap;
  const file = map.files?.[0];
  if (
    map.version !== "2" ||
    map.files?.length !== 1 ||
    !file ||
    file.name !== "file" ||
    file.offset !== 0 ||
    !Array.isArray(file.sizes) ||
    !Array.isArray(file.checksums) ||
    file.sizes.length !== file.checksums.length ||
    !file.checksums.every((checksum) => typeof checksum === "string") ||
    !file.sizes.every((size) => Number.isSafeInteger(size) && size > 0) ||
    file.sizes.reduce((sum, size) => sum + size, 0) !== expectedSize
  ) {
    throw new MacDifferentialDownloadError(`${source} blockmap is invalid or mismatches DMG size`);
  }
  return map;
}

async function* readRange(
  operation: ReturnType<typeof computeOperations>[number],
  { artifact, fetcher, signal }: MacDownloadOptions,
): AsyncGenerator<Uint8Array> {
  const { start, end } = operation;
  const range = `${start}-${end - 1}`;
  const response = await fetcher(artifact.url, {
    signal,
    headers: { Range: `bytes=${range}` },
  });
  if (
    response.status !== 206 ||
    response.headers.get("Content-Range") !== `bytes ${range}/${artifact.size}` ||
    !response.body
  ) {
    await response.body?.cancel();
    throw new MacDifferentialDownloadError(`invalid Range response (HTTP ${response.status})`);
  }
  let remaining = end - start;
  for await (const chunk of response.body) {
    remaining -= chunk.length;
    if (remaining < 0) throw new MacDifferentialDownloadError("Range body exceeds declared length");
    yield chunk;
  }
  if (remaining !== 0) throw new MacDifferentialDownloadError("Range body is incomplete");
}

async function getDifferentialBody(options: MacDownloadOptions) {
  const { artifact, directory, installedVersion, targetVersion, signal, onProgress } = options;
  if (!artifact.hasExternalBlockMap) return "target manifest has no DMG blockmap";
  if (!semver.valid(installedVersion)) return "invalid installed version";
  const prefix = `LCode-${targetVersion}-mac-`;
  const suffix = artifact.fileName.slice(prefix.length);
  if (!artifact.fileName.startsWith(prefix) || !/^(x64|arm64)\.dmg$/u.test(suffix)) {
    return "target DMG filename does not match version and architecture";
  }
  const oldName = `LCode-${installedVersion}-mac-${suffix}`;
  const oldPath = join(dirname(directory), `mac-${installedVersion}`, oldName);
  const base = await lstat(oldPath).catch(() => null);
  if (!base?.isFile() || base.size === 0) return "installed DMG cache is unavailable";

  const targetUrl = new URL(artifact.url);
  const downloadRoot = "/api/v1/releases/download/";
  if (
    decodeURIComponent(targetUrl.pathname) !==
    `${downloadRoot}v${targetVersion}/${artifact.fileName}`
  ) {
    return "target DMG does not use the versioned download route";
  }
  const oldMapUrl = new URL(targetUrl.origin);
  oldMapUrl.pathname = `${downloadRoot}${encodeURIComponent(`v${installedVersion}`)}/${oldName}.blockmap`;
  targetUrl.pathname += ".blockmap";
  const oldMap = await readBlockMap(oldMapUrl, base.size, "installed", options);
  const newMap = await readBlockMap(targetUrl, artifact.size, "target", options);
  const plan = computeOperations(oldMap, newMap, logger);
  const downloads = plan.filter(({ kind }) => kind === OperationKind.DOWNLOAD);
  const downloadBytes = downloads.reduce((bytes, { start, end }) => bytes + end - start, 0);
  // 避免因压缩块变化太多而增加大量往返请求，直接走同一版本的完整包。
  const planSummary = `ranges=${downloads.length} downloadBytes=${downloadBytes} dmgBytes=${artifact.size}`;
  if (downloads.length > MAX_RANGE_REQUESTS || downloadBytes >= artifact.size * 0.85) {
    return `differential plan exceeds limits (${planSummary})`;
  }

  logger.info(
    `[auto-update] DMG differential: ${installedVersion} -> ${targetVersion} ${planSummary}`,
  );
  return (async function* () {
    let downloadedBytes = 0;
    // 修复原因：写入完整 DMG 的进度包含旧包复制的字节，下载进度只统计网络 Range 响应体。
    if (downloadBytes > 0 && !signal?.aborted) onProgress?.(0, downloadBytes);
    for (const operation of plan) {
      if (signal?.aborted) throw new Error("cancelled");
      if (operation.kind === OperationKind.DOWNLOAD) {
        for await (const chunk of readRange(operation, options)) {
          yield chunk;
          if (signal?.aborted) throw new Error("cancelled");
          downloadedBytes += chunk.length;
          onProgress?.(downloadedBytes, downloadBytes);
        }
      } else {
        yield* createReadStream(oldPath, {
          start: operation.start,
          end: operation.end - 1,
          signal,
        });
      }
    }
  })();
}

export async function downloadMacUpdateArtifact(options: MacDownloadOptions): Promise<string> {
  const { artifact, installedVersion, targetVersion, signal, onProgress } = options;
  const versions = `${installedVersion} -> ${targetVersion}`;
  let downloadMode: "differential" | "full" | undefined;
  const fetchFullDmg: UpdateArtifactFetch = async (url, request) => {
    if (signal?.aborted) throw new Error("cancelled");
    downloadMode = "full";
    onProgress?.(0, artifact.size);
    return options.fetcher(url, request);
  };
  const fullDmgOptions = {
    ...options,
    fetcher: fetchFullDmg,
    onProgress: (bytes: number, total: number) => {
      // 校验器命中目标缓存时也会报告整包字节，此时没有启动网络下载。
      if (downloadMode === "full") onProgress?.(bytes, total);
    },
  };

  try {
    return await downloadVerifiedUpdateArtifact({
      ...fullDmgOptions,
      fetcher: async (url, request) => {
        downloadMode = "differential";
        const body = await getDifferentialBody(options).catch((error: unknown) => {
          if (error instanceof MacDifferentialDownloadError) throw error;
          throw new MacDifferentialDownloadError("unable to prepare DMG differential plan");
        });
        if (typeof body !== "string") return { ok: true, status: 200, statusText: "", body };
        if (signal?.aborted) throw new Error("cancelled");
        logger.info(`[auto-update] DMG full download: ${versions}, ${body}`);
        return fetchFullDmg(url, request);
      },
    });
  } catch (error) {
    if (signal?.aborted) throw new Error("cancelled");
    if (downloadMode !== "differential") throw error;
    // 旧 DMG 可能被清理或破坏。只在临时文件通过最终摘要校验后才允许安装。
    const reason =
      error instanceof MacDifferentialDownloadError
        ? error.message
        : "DMG reconstruction or verification failed";
    logger.warn(
      `[auto-update] DMG differential download failed, using full package: ${versions}, ${reason}`,
    );
    return downloadVerifiedUpdateArtifact(fullDmgOptions);
  }
}
