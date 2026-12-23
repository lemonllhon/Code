import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  PPOCR_MIRROR_BASE_URL,
  PPOCR_MODEL_FILES,
  PPOCR_MODEL_LICENSE,
  PPOCR_MODEL_NAME,
  PPOCR_PIN_DIR_NAME,
  PPOCR_PRIMARY_BASE_URL,
  buildOcrModelFileUrl,
  normalizeOcrMirrorBaseUrl,
  type PrivacyOcrModelFileSpec,
  type PrivacyOcrModelStatus,
} from "@lcode/shared";

export interface PrivacyOcrModelDownloadProgress {
  fileId: PrivacyOcrModelFileSpec["id"];
  fileName: string;
  downloadedBytes: number;
  totalBytes: number;
  sourceUrl: string;
}

export interface PrivacyOcrModelManagerOptions {
  dataBaseDir: string;
  files?: readonly PrivacyOcrModelFileSpec[];
  pinDirName?: string;
  defaultBaseUrls?: readonly string[];
  fetchImpl?: typeof fetch;
  systemEngineName?: string;
}

async function computeFileDigest(filePath: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(filePath)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.byteLength;
    hash.update(buf);
  }
  return { size, sha256: hash.digest("hex") };
}

async function matchesFileSpec(filePath: string, spec: PrivacyOcrModelFileSpec): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size !== spec.size) return false;
    const digest = await computeFileDigest(filePath);
    return digest.size === spec.size && digest.sha256 === spec.sha256;
  } catch {
    return false;
  }
}

/**
 * 本地 PP-OCRv6 权重下载与离线导入管理器。
 * 所有下载源（Hugging Face、hf-mirror.com、自建镜像、离线目录）均强制校验字节数与 SHA-256 后原子落盘。
 */
export class PrivacyOcrModelManager {
  private readonly rootDir: string;
  private readonly installDir: string;
  private readonly files: readonly PrivacyOcrModelFileSpec[];
  private readonly totalBytes: number;
  private readonly defaultBaseUrls: readonly string[];
  private readonly fetchImpl: typeof fetch;
  private readonly systemEngineName?: string;
  private downloading = false;
  private lastError?: string;

  constructor(options: PrivacyOcrModelManagerOptions) {
    this.files = options.files ?? PPOCR_MODEL_FILES;
    this.totalBytes = this.files.reduce((sum, file) => sum + file.size, 0);
    const pinDir = options.pinDirName ?? PPOCR_PIN_DIR_NAME;
    this.rootDir = join(options.dataBaseDir, "models", "pp-ocr");
    this.installDir = join(this.rootDir, pinDir);
    this.defaultBaseUrls = options.defaultBaseUrls ?? [
      PPOCR_PRIMARY_BASE_URL,
      PPOCR_MIRROR_BASE_URL,
    ];
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.systemEngineName = options.systemEngineName;
  }

  getInstallDir(): string {
    return this.installDir;
  }

  async getStatus(): Promise<PrivacyOcrModelStatus> {
    let downloadedBytes = 0;
    let allPresent = this.files.length > 0;
    for (const file of this.files) {
      try {
        const info = await stat(join(this.installDir, file.fileName));
        if (info.isFile() && info.size === file.size) {
          downloadedBytes += info.size;
        } else {
          allPresent = false;
        }
      } catch {
        allPresent = false;
      }
    }
    return {
      modelName: PPOCR_MODEL_NAME,
      license: PPOCR_MODEL_LICENSE,
      installed: allPresent,
      totalBytes: this.totalBytes,
      downloadedBytes,
      downloading: this.downloading,
      installDir: this.installDir,
      ...(this.systemEngineName ? { systemEngineName: this.systemEngineName } : {}),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async verifyInstalled(): Promise<boolean> {
    if (this.files.length === 0) return false;
    for (const file of this.files) {
      if (!(await matchesFileSpec(join(this.installDir, file.fileName), file))) {
        return false;
      }
    }
    return true;
  }

  private candidateUrlsFor(file: PrivacyOcrModelFileSpec, mirrorUrl?: string): string[] {
    const bases: string[] = [];
    const custom = normalizeOcrMirrorBaseUrl(mirrorUrl);
    if (custom) bases.push(custom);
    for (const builtin of this.defaultBaseUrls) {
      const normalized = normalizeOcrMirrorBaseUrl(builtin);
      if (normalized && !bases.includes(normalized)) bases.push(normalized);
    }
    return bases.map((base) => buildOcrModelFileUrl(file, base));
  }

  async download(options?: {
    mirrorUrl?: string;
    signal?: AbortSignal;
    onProgress?: (progress: PrivacyOcrModelDownloadProgress) => void;
  }): Promise<PrivacyOcrModelStatus> {
    if (this.downloading) {
      throw new Error("PP-OCR model download is already in progress");
    }
    this.downloading = true;
    this.lastError = undefined;
    try {
      await mkdir(this.installDir, { recursive: true });
      let completedPrefixBytes = 0;
      for (const file of this.files) {
        options?.signal?.throwIfAborted();
        const finalPath = join(this.installDir, file.fileName);
        if (await matchesFileSpec(finalPath, file)) {
          completedPrefixBytes += file.size;
          continue;
        }
        const candidates = this.candidateUrlsFor(file, options?.mirrorUrl);
        if (candidates.length === 0) {
          throw new Error(`No valid download source configured for ${file.fileName}`);
        }
        await this.downloadSingleFile(
          file,
          finalPath,
          candidates,
          completedPrefixBytes,
          options?.signal,
          options?.onProgress,
        );
        completedPrefixBytes += file.size;
      }
      await this.cleanupStalePinDirs();
      return this.getStatus();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.downloading = false;
    }
  }

  private async downloadSingleFile(
    file: PrivacyOcrModelFileSpec,
    finalPath: string,
    candidates: string[],
    completedPrefixBytes: number,
    signal?: AbortSignal,
    onProgress?: (progress: PrivacyOcrModelDownloadProgress) => void,
  ): Promise<void> {
    const errors: string[] = [];
    for (const url of candidates) {
      signal?.throwIfAborted();
      const tmpPath = `${finalPath}.tmp`;
      try {
        await rm(tmpPath, { force: true });
        const response = await this.fetchImpl(url, { signal, redirect: "follow" });
        if (!response.ok || !response.body) {
          errors.push(`${url}: HTTP ${response.status}`);
          continue;
        }
        const hash = createHash("sha256");
        let written = 0;
        const out = createWriteStream(tmpPath);
        try {
          for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
            signal?.throwIfAborted();
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            written += buf.byteLength;
            if (written > file.size) {
              throw new Error(`Response exceeded expected size (${file.size} B)`);
            }
            hash.update(buf);
            if (!out.write(buf)) {
              await new Promise<void>((resolve, reject) => {
                out.once("drain", resolve);
                out.once("error", reject);
              });
            }
            onProgress?.({
              fileId: file.id,
              fileName: file.fileName,
              downloadedBytes: completedPrefixBytes + written,
              totalBytes: this.totalBytes,
              sourceUrl: url,
            });
          }
          await new Promise<void>((resolve, reject) => {
            out.end((err?: Error | null) => (err ? reject(err) : resolve()));
          });
        } catch (streamErr) {
          out.destroy();
          throw streamErr;
        }
        const digest = hash.digest("hex");
        if (written !== file.size || digest !== file.sha256) {
          throw new Error(
            `Integrity mismatch for ${file.fileName} (size ${written}/${file.size}, sha256 ${digest.slice(0, 12)})`,
          );
        }
        await rename(tmpPath, finalPath);
        return;
      } catch (err) {
        await rm(tmpPath, { force: true }).catch(() => undefined);
        if (signal?.aborted) throw err;
        errors.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new Error(`Failed to download ${file.fileName}: ${errors.join("; ")}`);
  }

  /** 从离线目录导入已下载权重；全部文件通过字节数与 SHA-256 校验后原子落盘。 */
  async importOffline(sourceDir: string): Promise<PrivacyOcrModelStatus> {
    if (this.downloading) {
      throw new Error("PP-OCR model download is already in progress");
    }
    this.lastError = undefined;
    await mkdir(this.installDir, { recursive: true });
    const staged: Array<{ tmpPath: string; finalPath: string }> = [];
    try {
      for (const file of this.files) {
        const srcPath = join(sourceDir, file.fileName);
        if (!(await matchesFileSpec(srcPath, file))) {
          throw new Error(`Offline file verification failed for ${file.fileName}`);
        }
        const finalPath = join(this.installDir, file.fileName);
        const tmpPath = `${finalPath}.tmp`;
        const hash = createHash("sha256");
        let written = 0;
        const out = createWriteStream(tmpPath);
        try {
          for await (const chunk of createReadStream(srcPath)) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            written += buf.byteLength;
            hash.update(buf);
            if (!out.write(buf)) {
              await new Promise<void>((resolve, reject) => {
                out.once("drain", resolve);
                out.once("error", reject);
              });
            }
          }
          await new Promise<void>((resolve, reject) => {
            out.end((err?: Error | null) => (err ? reject(err) : resolve()));
          });
        } catch (copyErr) {
          out.destroy();
          throw copyErr;
        }
        if (written !== file.size || hash.digest("hex") !== file.sha256) {
          throw new Error(`Offline file changed during copy for ${file.fileName}`);
        }
        staged.push({ tmpPath, finalPath });
      }
      for (const entry of staged) {
        await rename(entry.tmpPath, entry.finalPath);
      }
      await this.cleanupStalePinDirs();
      return this.getStatus();
    } catch (error) {
      for (const entry of staged) {
        await rm(entry.tmpPath, { force: true }).catch(() => undefined);
      }
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async remove(): Promise<PrivacyOcrModelStatus> {
    if (this.downloading) {
      throw new Error("Cannot remove PP-OCR model while download is in progress");
    }
    this.lastError = undefined;
    await rm(this.installDir, { recursive: true, force: true });
    return this.getStatus();
  }

  private async cleanupStalePinDirs(): Promise<void> {
    const removeStale = async () => {
      const entries = await readdir(this.rootDir, { withFileTypes: true });
      const keep = this.installDir;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const full = join(this.rootDir, entry.name);
        if (full !== keep) {
          await rm(full, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    };
    try {
      await removeStale();
    } catch (_rootDirUnavailable) {
      // rootDir 尚未创建或读取受限时忽略清理
      void _rootDirUnavailable;
    }
  }
}
