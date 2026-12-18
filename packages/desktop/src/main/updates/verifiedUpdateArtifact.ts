import { mkdir, rm, stat } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { computeFileSha512Base64, downloadFullWithConcurrency } from "./parallelRangeDownloader.js";

interface UpdateArtifactManifestFile {
  url?: string | null;
  fallbackUrls?: readonly string[] | null;
  mirrors?: readonly string[] | null;
  sha512?: string | null;
  size?: number | null;
  lcodeBlockMap?: boolean;
  blockMapSize?: number;
}

export interface UpdateArtifactManifestLike {
  files?: Array<UpdateArtifactManifestFile | null> | null;
  lcodeManifestBaseUrl?: string | null;
  lcodeInstallExtensions?: readonly string[] | null;
}

export interface VerifiedUpdateArtifact {
  url: string;
  fallbackUrls?: readonly string[];
  fileName: string;
  sha512: string;
  size: number;
  hasExternalBlockMap?: true;
  hasEmbeddedBlockMap?: true;
}

interface UpdateArtifactResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
}

export type UpdateArtifactFetch = (
  url: string,
  options: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<UpdateArtifactResponse>;

export function resolveUpdateInstallExtensions(
  platform: NodeJS.Platform,
  linuxExtensions: readonly string[] | null,
): readonly string[] {
  if (platform === "win32") return [".exe"];
  if (platform === "darwin") return [".dmg"];
  if (platform === "linux" && linuxExtensions?.length) return linuxExtensions;
  throw new Error(`Unsupported desktop update install format: ${platform}`);
}

function normalizeSha512(value: string | null | undefined): string {
  const normalized = value?.trim() ?? "";
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(normalized)) {
    throw new Error("Update artifact is missing a valid SHA-512 checksum");
  }
  const decoded = Buffer.from(normalized, "base64");
  if (decoded.length !== 64 || decoded.toString("base64") !== normalized) {
    throw new Error("Update artifact is missing a valid SHA-512 checksum");
  }
  return normalized;
}

function normalizeInstallExtensions(values: readonly string[] | null | undefined): string[] {
  const extensions = (values ?? [])
    .map((value) => value.trim().toLowerCase())
    .filter((value) => /^\.[a-z0-9.]+$/u.test(value));
  if (extensions.length === 0) {
    throw new Error("Update manifest has no current install format");
  }
  return [...new Set(extensions)];
}

function resolveArtifactUrl(value: string, baseUrl: string | null | undefined): URL {
  let url: URL;
  try {
    url = new URL(value, baseUrl?.trim() || undefined);
  } catch {
    throw new Error("Update artifact URL is invalid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Update artifact URL must use HTTP or HTTPS");
  }
  return url;
}

function readArtifactFileName(url: URL, extensions: readonly string[]): string {
  let fileName: string;
  try {
    fileName = posix.basename(decodeURIComponent(url.pathname));
  } catch {
    throw new Error("Update artifact filename is invalid");
  }
  const normalized = fileName.toLowerCase();
  if (!fileName || !extensions.some((extension) => normalized.endsWith(extension))) {
    throw new Error("Update manifest contains no artifact for the current install format");
  }
  return fileName;
}

export function selectVerifiedUpdateArtifact(
  manifest: UpdateArtifactManifestLike,
): VerifiedUpdateArtifact {
  const extensions = normalizeInstallExtensions(manifest.lcodeInstallExtensions);
  const candidate = manifest.files?.find((file) => {
    if (typeof file?.url !== "string") return false;
    try {
      const pathname = resolveArtifactUrl(
        file.url,
        manifest.lcodeManifestBaseUrl,
      ).pathname.toLowerCase();
      return extensions.some((extension) => pathname.endsWith(extension));
    } catch {
      return false;
    }
  });
  if (!candidate?.url) {
    throw new Error("Update manifest contains no artifact for the current install format");
  }

  const url = resolveArtifactUrl(candidate.url, manifest.lcodeManifestBaseUrl);
  const size = candidate.size;
  if (!Number.isSafeInteger(size) || Number(size) <= 0) {
    throw new Error("Update artifact is missing a valid size");
  }
  const fileName = readArtifactFileName(url, extensions);
  const blockMapSize = candidate.blockMapSize ?? 0;
  const fallbackUrls = [...(candidate.fallbackUrls ?? []), ...(candidate.mirrors ?? [])]
    .map((entry) => {
      try {
        return resolveArtifactUrl(entry, manifest.lcodeManifestBaseUrl).href;
      } catch {
        return null;
      }
    })
    .filter((href): href is string => Boolean(href && href !== url.href));
  return {
    url: url.href,
    ...(fallbackUrls.length > 0 ? { fallbackUrls: [...new Set(fallbackUrls)] } : {}),
    fileName,
    sha512: normalizeSha512(candidate.sha512),
    size: Number(size),
    ...(candidate.lcodeBlockMap === true ? { hasExternalBlockMap: true } : {}),
    ...(fileName.toLowerCase().endsWith(".appimage") &&
    Number.isSafeInteger(blockMapSize) &&
    blockMapSize > 0 &&
    blockMapSize <= 4 * 1024 ** 2 &&
    blockMapSize + 4 < Number(size)
      ? { hasEmbeddedBlockMap: true }
      : {}),
  };
}

export async function isVerifiedCachedUpdateArtifact(
  path: string,
  artifact: VerifiedUpdateArtifact,
): Promise<boolean> {
  const file = await stat(path).catch(() => null);
  if (!file?.isFile() || file.size !== artifact.size) return false;
  return (await computeFileSha512Base64(path)) === artifact.sha512;
}

export async function downloadVerifiedUpdateArtifact(options: {
  artifact: VerifiedUpdateArtifact;
  directory: string;
  fetcher: UpdateArtifactFetch;
  signal?: AbortSignal;
  concurrency?: number;
  chunkBytes?: number;
  minParallelBytes?: number;
  onProgress?: (transferredBytes: number, totalBytes: number) => void;
}): Promise<string> {
  const { artifact, fetcher, signal, concurrency, chunkBytes, minParallelBytes, onProgress } =
    options;
  await mkdir(options.directory, { recursive: true });
  const destination = resolve(options.directory, artifact.fileName);
  if (await isVerifiedCachedUpdateArtifact(destination, artifact)) {
    onProgress?.(artifact.size, artifact.size);
    return destination;
  }
  await rm(destination, { force: true });

  return downloadFullWithConcurrency({
    url: artifact.url,
    ...(artifact.fallbackUrls?.length ? { fallbackUrls: artifact.fallbackUrls } : {}),
    destinationPath: destination,
    expectedSize: artifact.size,
    expectedSha512: artifact.sha512,
    fetcher,
    signal,
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(chunkBytes !== undefined ? { chunkBytes } : {}),
    ...(minParallelBytes !== undefined ? { minParallelBytes } : {}),
    onProgress: onProgress ? (p) => onProgress(p.transferred, p.total) : undefined,
  });
}
