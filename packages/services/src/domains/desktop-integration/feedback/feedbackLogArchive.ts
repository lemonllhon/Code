import { once } from "node:events";
import { constants, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { join, posix } from "node:path";
import { PassThrough } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { redactFeedbackText, LCODE_VERSION, LCODE_COMMIT } from "@lcode/shared";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const ZIP_CHUNK_BYTES = 64 * 1024;

async function appendRedactedLog(zip: ZipFile, name: string, data: Buffer, signal: AbortSignal) {
  signal.throwIfAborted();
  // yazl 在中央目录写完前会保留每个条目的回调。传入可排空的流，避免回调持有整份 Buffer。
  const input = new PassThrough();
  try {
    zip.addReadStreamLazy(name, (provide) => provide(null, input));
    for (let offset = 0; offset < data.length; offset += ZIP_CHUNK_BYTES) {
      if (!input.write(data.subarray(offset, offset + ZIP_CHUNK_BYTES))) {
        await once(input, "drain", { signal });
      }
    }
    input.end();
    await finished(input, { cleanup: true, signal });
  } finally {
    input.destroy();
  }
}

interface FeedbackLogSource {
  directory: string;
  archivePrefix: string;
  exitLogsOnly?: boolean;
}

function decodeDiagnosticLog(buffer: Buffer): string | null {
  try {
    const encoding =
      buffer[0] === 0xff && buffer[1] === 0xfe
        ? "utf-16le"
        : buffer[0] === 0xfe && buffer[1] === 0xff
          ? "utf-16be"
          : "utf-8";
    const text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
    for (const character of text) {
      const code = character.charCodeAt(0);
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) return null;
    }
    return text;
  } catch {
    return null;
  }
}

/** 反馈上传唯一归档入口：白名单来源、有界读取、无法安全解码时禁止原文兜底。 */
export async function createFeedbackDiagnosticArchive(options: {
  sources: readonly FeedbackLogSource[];
  outputRootDir: string;
  now?: () => Date;
  maxTotalBytes?: number;
  onProgress?: (event: { processedBytes: number; totalBytes: number }) => void;
}): Promise<{ path: string; size: number }> {
  const now = options.now?.() ?? new Date();
  // 按本地自然日筛选文件；次日零点由日历计算，兼容夏令时的 23/25 小时日。
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const isToday = (mtimeMs: number) => mtimeMs >= dayStart && mtimeMs < dayEnd;
  await mkdir(options.outputRootDir, { recursive: true });
  const outputDir = await mkdtemp(join(options.outputRootDir, "archive-"));
  const path = join(outputDir, "lcode-diagnostic-logs.zip");
  let includedLogFiles = 0;
  const skippedLogFilesByReason: Record<string, number> = {};
  const skipLogFile = (reason: string) => {
    skippedLogFilesByReason[reason] = (skippedLogFilesByReason[reason] ?? 0) + 1;
  };
  let totalBytes = 0;
  let visited = 0;
  const budget = Math.min(options.maxTotalBytes ?? MAX_TOTAL_BYTES, MAX_TOTAL_BYTES);
  const zip = new ZipFile();
  const controller = new AbortController();
  const { signal } = controller;
  zip.on("error", (error: Error) => controller.abort(error));
  const writing = pipeline(zip.outputStream, createWriteStream(path, { mode: 0o600 }), { signal });
  // 输出失败时同时唤醒正在等待 drain 的输入。原错误留给下面的统一清理。
  void writing.catch((error: unknown) => controller.abort(error));
  try {
    options.onProgress?.({ processedBytes: 0, totalBytes: 0 });
    for (const source of options.sources) {
      // 不跟随诊断根目录本身的链接；规范化系统目录别名（如 macOS /var）。
      const root = await realpath(source.directory).catch(() => null);
      if (!root || !(await lstat(source.directory).catch(() => null))?.isDirectory()) continue;
      const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
        if (depth > 4 || visited >= 2000) return;
        const names = await readdir(directory, { withFileTypes: true }).catch(() => []);
        for (const entry of names.sort((a, b) => a.name.localeCompare(b.name))) {
          signal.throwIfAborted();
          if (++visited > 2000) return;
          if (entry.isSymbolicLink()) continue;
          const absolutePath = join(directory, entry.name);
          const name = posix.join(prefix, entry.name);
          if (entry.isDirectory() && !source.exitLogsOnly) {
            await walk(absolutePath, name, depth + 1);
            continue;
          }
          if (
            !entry.isFile() ||
            !(source.exitLogsOnly
              ? entry.name.endsWith(".exit.log")
              : /(?:\.log(?:\.\d+)?|\.jsonl|\.ndjson)$/i.test(entry.name))
          )
            continue;
          if ((await realpath(absolutePath).catch(() => null)) !== absolutePath) {
            skipLogFile("unsafe-path");
            continue;
          }
          const info = await lstat(absolutePath).catch(() => null);
          if (
            !info?.isFile() ||
            info.nlink !== 1 ||
            info.size > MAX_FILE_BYTES ||
            totalBytes + info.size > budget ||
            !isToday(info.mtimeMs)
          ) {
            skipLogFile("metadata-policy");
            continue;
          }
          // O_NOFOLLOW 防止检查后把文件替换为链接；按打开后的 inode 再校验。
          const handle = await open(
            absolutePath,
            constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
          ).catch(() => null);
          if (!handle) {
            skipLogFile("open-failed");
            continue;
          }
          try {
            const opened = await handle.stat();
            if (
              !opened.isFile() ||
              opened.nlink !== 1 ||
              opened.ino !== info.ino ||
              opened.dev !== info.dev ||
              !isToday(opened.mtimeMs) ||
              opened.size > MAX_FILE_BYTES ||
              totalBytes + opened.size > budget
            ) {
              skipLogFile("opened-file-policy");
              continue;
            }
            // 日志追加是正常场景：只读打开时确认的长度，后续追加留待下次归档。
            // 不能用 size+1 探测增长并丢弃整份 active 日志；短读则仍保守跳过。
            const bytes = Buffer.alloc(opened.size);
            let length = 0;
            while (length < bytes.length) {
              const read = await handle.read(bytes, length, bytes.length - length, length);
              if (!read.bytesRead) break;
              length += read.bytesRead;
            }
            if (length !== opened.size) {
              skipLogFile("short-read");
              continue;
            }
            const text = decodeDiagnosticLog(bytes.subarray(0, length));
            if (text === null) {
              skipLogFile("unsupported-text");
              continue;
            }
            const data = Buffer.from(redactFeedbackText(text, { diagnostic: true }));
            if (data.length > MAX_FILE_BYTES || totalBytes + data.length > budget) {
              skipLogFile("redacted-size-limit");
              continue;
            }
            await appendRedactedLog(zip, name, data, signal);
            includedLogFiles++;
            totalBytes += Math.max(length, data.length);
          } finally {
            await handle.close();
          }
        }
      };
      await walk(root, source.archivePrefix, 0);
    }
    signal.throwIfAborted();
    zip.addBuffer(
      Buffer.from(
        [
          "LCode diagnostic logs",
          `timestamp: ${now.toISOString()}`,
          `appVersion: ${LCODE_VERSION}`,
          `commit: ${LCODE_COMMIT}`,
          `node: ${process.version}`,
          `os: ${platform()} ${release()} (${arch()})`,
          `includedLogFiles: ${includedLogFiles}`,
          `skippedLogFiles: ${Object.values(skippedLogFilesByReason).reduce((sum, count) => sum + count, 0)}`,
          `skippedLogFilesByReason: ${JSON.stringify(skippedLogFilesByReason)}`,
          "Scope: diagnostic text log files modified today (local time); credentials and structured payloads redacted.",
        ].join("\n"),
      ),
      "about.txt",
    );
    zip.end();
    await writing;
    const { size } = await stat(path);
    options.onProgress?.({ processedBytes: size, totalBytes: size });
    return { path, size };
  } catch (error) {
    controller.abort(error);
    await writing.catch(() => {});
    await rm(outputDir, { recursive: true, force: true });
    throw signal.reason;
  }
}
