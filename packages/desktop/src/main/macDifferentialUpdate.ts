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
import { logger } from "./logger.js";
import { downloadVerifiedUpdateArtifact } from "./verifiedUpdateArtifact.js";

const decompress = promisify(gunzip);
const MAX_MAP_BYTES = 4 * 1024 ** 2;
const MAX_MAP_OUTPUT_BYTES = 16 * 1024 ** 2;
const MAX_RANGE_REQUESTS = 256;
type BlockMap = Parameters<typeof computeOperations>[0];
type MacDownloadOptions = Omit<Parameters<typeof downloadVerifiedUpdateArtifact>[0], "fetcher"> & {
  installedVersion: string;
  targetVersion: string;
  fetcher: (url: string, options: RequestInit) => Promise<Response>;
  onDifferentialFailure: (error: unknown) => void;
};

async function readBlockMap(
  url: URL,
  expectedSize: number,
  { fetcher, signal }: MacDownloadOptions,
): Promise<BlockMap> {
  const response = await fetcher(url.href, { signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Update blockmap unavailable: HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_MAP_BYTES) throw new Error("Update blockmap exceeds size limit");
    chunks.push(chunk);
  }
  const json = await decompress(Buffer.concat(chunks), { maxOutputLength: MAX_MAP_OUTPUT_BYTES });
  const map = JSON.parse(json.toString("utf8")) as BlockMap;
  const file = map.files?.[0];
  if (
    map.version !== "2" ||
    map.files.length !== 1 ||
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
    throw new Error("Invalid update blockmap");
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
    throw new Error("Update download returned an invalid byte range");
  }
  let remaining = end - start;
  for await (const chunk of response.body) {
    remaining -= chunk.length;
    if (remaining < 0) throw new Error("Update byte range exceeds declared length");
    yield chunk;
  }
  if (remaining !== 0) throw new Error("Update byte range is incomplete");
}

async function getDifferentialBody(options: MacDownloadOptions) {
  const { artifact, directory, installedVersion, targetVersion, signal } = options;
  if (!artifact.hasExternalBlockMap || !semver.valid(installedVersion)) return null;
  const prefix = `LCode-${targetVersion}-mac-`;
  const suffix = artifact.fileName.slice(prefix.length);
  if (!artifact.fileName.startsWith(prefix) || !/^(x64|arm64)\.dmg$/u.test(suffix)) return null;
  const oldName = `LCode-${installedVersion}-mac-${suffix}`;
  const oldPath = join(dirname(directory), `mac-${installedVersion}`, oldName);
  const base = await lstat(oldPath).catch(() => null);
  if (!base?.isFile() || base.size === 0) return null;

  const targetUrl = new URL(artifact.url);
  const downloadRoot = "/api/v1/releases/download/";
  if (
    decodeURIComponent(targetUrl.pathname) !==
    `${downloadRoot}v${targetVersion}/${artifact.fileName}`
  )
    return null;
  const oldMapUrl = new URL(targetUrl.origin);
  oldMapUrl.pathname = `${downloadRoot}${encodeURIComponent(`v${installedVersion}`)}/${oldName}.blockmap`;
  targetUrl.pathname += ".blockmap";
  const oldMap = await readBlockMap(oldMapUrl, base.size, options);
  const newMap = await readBlockMap(targetUrl, artifact.size, options);
  const plan = computeOperations(oldMap, newMap, logger);
  const downloads = plan.filter(({ kind }) => kind === OperationKind.DOWNLOAD);
  const downloadBytes = downloads.reduce((bytes, { start, end }) => bytes + end - start, 0);
  // 避免因压缩块变化太多而增加大量往返请求，直接走同一版本的完整包。
  if (downloads.length > MAX_RANGE_REQUESTS || downloadBytes >= artifact.size * 0.85) return null;

  return (async function* () {
    for (const operation of plan) {
      if (signal?.aborted) throw new Error("cancelled");
      if (operation.kind === OperationKind.DOWNLOAD) yield* readRange(operation, options);
      else {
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
  let triedDifferential = false;
  try {
    return await downloadVerifiedUpdateArtifact({
      ...options,
      fetcher: async (url, request) => {
        triedDifferential = options.artifact.hasExternalBlockMap === true;
        const body = await getDifferentialBody(options);
        if (body) return { ok: true, status: 200, statusText: "", body };
        triedDifferential = false;
        return options.fetcher(url, request);
      },
    });
  } catch (error) {
    if (options.signal?.aborted) throw new Error("cancelled");
    if (!triedDifferential) throw error;
    // 旧 DMG 可能被清理或破坏。只在临时文件通过最终摘要校验后才允许安装。
    options.onDifferentialFailure(error);
    return downloadVerifiedUpdateArtifact(options);
  }
}
