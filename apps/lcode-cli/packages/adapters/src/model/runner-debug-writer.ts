import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { appendFile, lstat, mkdir, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { cleanupDiagnosticFiles, createDailyDiagnosticQueue } from "@lcode/shared/node";
import { sanitizeModelIODebugRecord } from "./runner-debug-redaction.js";
import { stringMetadata } from "./runner-record.js";
import {
  buildModelIOCompactionState,
  compactModelIORecord,
  prepareModelIORecordForWrite,
  type ModelIOCompactionState,
} from "./runner-debug-compaction.js";

// 生产环境 rollout 目录最多保留的 model-io 会话文件数。超出删最旧。
const MAX_ROLLOUT_FILES = 3;
// 生产环境单个 session 的 model-io 文件硬上限。诊断日志不能因为无限增长影响 agent 主流程。
const MAX_ROLLOUT_SESSION_BYTES = 64 * 1024 * 1024;
// 开发态保留更多上下文，但仍避免单个 debug 文件无限膨胀。
const MAX_DEBUG_SESSION_BYTES = 256 * 1024 * 1024;
// 缓存缺失或文件超限后写 baseline 时，仅保留最近上下文，避免长 session 重启后再次写出巨型记录。
const MAX_ROLLOUT_BASELINE_MESSAGES = 64;
const MAX_DEBUG_BASELINE_MESSAGES = 256;

// 每个会话文件只有此写入边界拥有 compaction 状态；纯投影 helper 不保存第二份缓存。
const modelIOCompactionStates = new Map<string, ModelIOCompactionState>();
const directoryQueues = new Map<string, ReturnType<typeof createDailyDiagnosticQueue>>();

function getDirectoryQueue(directory: string) {
  const dir = resolve(directory);
  let queue = directoryQueues.get(dir);
  if (!queue) {
    queue = createDailyDiagnosticQueue({
      cleanup: async (now) => {
        const result = await cleanupDiagnosticFiles({
          directory: dir,
          now,
          matches: (name) => /^model-io-[\w-]+\.jsonl$/.test(name),
        });
        for (const file of result.deletedFiles) modelIOCompactionStates.delete(file);
        return result.failedFiles.length === 0;
      },
    });
    directoryQueues.set(dir, queue);
  }
  return queue;
}

/** 永久清理已由 SessionStore 核验的聊天；与写入共用文件名规则，不扫描其他会话。 */
export async function deleteModelIODebugRecords(
  sessionIds: readonly string[],
  directories: readonly string[],
): Promise<void> {
  const segments = [...new Set(sessionIds)].map((id) => {
    const segment = sanitizeFileSegment(id);
    // 历史日志写入会折叠非法字符；删除必须拒绝碰撞，不能把一个 ID 映射成另一个会话文件。
    if (!segment || segment !== id)
      throw new Error("Invalid session ID for diagnostic file deletion");
    return segment;
  });
  const roots: string[] = [];
  for (const dir of new Set(directories.map((directory) => resolve(directory)))) {
    // 写盘现在异步建目录，先排空此前接纳的写入，避免把“尚未创建”误判为无需删除。
    await getDirectoryQueue(dir).flush();
    let stat;
    try {
      stat = await lstat(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const canonical = await realpath(dir);
    const same =
      process.platform === "win32"
        ? canonical.toLowerCase() === dir.toLowerCase()
        : canonical === dir;
    if (!stat.isDirectory() || stat.isSymbolicLink() || !same)
      throw new Error("Session diagnostic directory has been redirected or is a symlink");
    roots.push(dir);
  }
  for (const dir of roots) {
    await getDirectoryQueue(dir).run(
      async () => {
        for (const segment of segments) {
          const path = join(dir, `model-io-${segment}.jsonl`);
          // SQL purge 与写盘串行，避免异步 append 在删除完成后复活已删除聊天的诊断文件。
          await rm(path, { force: true });
          modelIOCompactionStates.delete(path);
        }
      },
      { preserveAcrossDays: true },
    );
  }
}

export async function writeModelIODebugRecord(
  record: Record<string, unknown>,
  debugDir?: string,
  isDev?: boolean,
  modelIoFullRetentionEnabled = false,
): Promise<void> {
  try {
    // model-I/O 诊断直接持久化 AI SDK 的 request/response headers，
    // 闲时 Provider 的 JWT、Coding Plan Key 与 ticket 因此会写入按 session 命名的文件。
    // 在统一落盘边界复用网络遥测脱敏，保证 generate/stream 及后续调用方都不会漏掉。
    const sanitizedRecord = sanitizeModelIODebugRecord(record);
    const development = isDev ?? false;
    const dir = resolve(debugDir ?? getModelIOBaseDir(isDev ?? false));
    await getDirectoryQueue(dir).run(async (now) => {
      await mkdir(dir, { recursive: true });
      const sessionSegment =
        sanitizeFileSegment(stringMetadata(sanitizedRecord.sessionId)) || "no-session";
      const fileName = `model-io-${sessionSegment}.jsonl`;
      const filePath = join(dir, fileName);
      const fileStats = await stat(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      // 即使 unlink 因权限暂时失败，也不能继续把昨天正文 append 到今天的同名 session 文件。
      const oldDay =
        fileStats &&
        fileStats.mtimeMs < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const fileExists = Boolean(fileStats && !oldDay);
      if (!fileExists) modelIOCompactionStates.delete(filePath);
      if (modelIoFullRetentionEnabled) {
        // 全量保留仅作用于当天，日期边界仍重建文件；其余跳过容量裁剪和上下文压缩。
        // 这是用户显式选择的诊断模式；更新 compaction state 使关闭后下一次 bounded 写入可平滑续接。
        await writeFile(filePath, `${stringifyDebugRecord(sanitizedRecord)}\n`, {
          encoding: "utf8",
          flag: oldDay ? "w" : "a",
        });
        modelIOCompactionStates.set(filePath, buildModelIOCompactionState(sanitizedRecord));
        return;
      }
      // 生产态(rollout)做容量上限,避免长期运行把磁盘刷爆;开发态(debug)也保留更高的单文件上限。
      // 同一 session 之前每次模型请求都会新建一个完整上下文文件，形成三角形重复；
      // 现在改为一个 session 一个 JSONL 文件，新请求 append 到同文件，只有新 session 才参与淘汰。
      if (!development && !fileExists) {
        await rotateModelIOFiles(dir, MAX_ROLLOUT_FILES - 1);
      }
      const existingBytes = fileExists ? fileStats!.size : 0;
      const maxSessionBytes = development ? MAX_DEBUG_SESSION_BYTES : MAX_ROLLOUT_SESSION_BYTES;
      const resetForSizeLimit = existingBytes >= maxSessionBytes;
      const preparedRecord = prepareModelIORecordForWrite(sanitizedRecord, development);
      const previousState =
        fileExists && !resetForSizeLimit ? modelIOCompactionStates.get(filePath) : undefined;
      const compacted = compactModelIORecord(preparedRecord, previousState, {
        maxBaselineMessages: development
          ? MAX_DEBUG_BASELINE_MESSAGES
          : MAX_ROLLOUT_BASELINE_MESSAGES,
        preserveFullBodyMessages: Boolean(preparedRecord.error),
      });
      const recordToWrite = resetForSizeLimit
        ? {
            ...compacted,
            modelIOReset: {
              maxFileBytes: maxSessionBytes,
              previousFileBytes: existingBytes,
              reason: "session_file_size_limit",
            },
          }
        : compacted;
      const line = `${stringifyDebugRecord(recordToWrite)}\n`;
      if (resetForSizeLimit || oldDay) {
        // 每次 append 前同步读取并 expand 整个历史 JSONL 的话，长 session 的 rollout
        // 文件达到 GB 级时会在 UTF-8 转换/V8 字符串分配阶段 native crash。超限时直接重置为
        // 当前 bounded baseline，保证诊断日志不会威胁 agent 主流程。
        await writeFile(filePath, line, "utf8");
      } else {
        await appendFile(filePath, line, "utf8");
      }
      modelIOCompactionStates.set(filePath, buildModelIOCompactionState(preparedRecord));
    });
  } catch {
    // Model I/O debug logging must never affect the model request path.
  }
}

// 保证目录下 model-io-*.jsonl 文件数不超过 maxFiles(为本次新 session 文件留位时传 maxFiles-1)。
async function rotateModelIOFiles(dir: string, maxFiles: number): Promise<void> {
  let files: string[];
  try {
    files = (await readdir(dir, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isFile() && entry.name.startsWith("model-io-") && entry.name.endsWith(".jsonl"),
      )
      .map((entry) => entry.name);
  } catch {
    return; // 目录刚创建/读取失败,无需淘汰
  }

  let removeCount = files.length - maxFiles;
  if (removeCount <= 0) {
    return;
  }

  const oldestFirst = (
    await Promise.all(
      files.map(async (name) => {
        try {
          return { name, mtimeMs: (await lstat(join(dir, name))).mtimeMs };
        } catch {
          return { name, mtimeMs: 0 };
        }
      }),
    )
  )
    .sort((left, right) => left.mtimeMs - right.mtimeMs)
    .map((entry) => entry.name);
  for (const name of oldestFirst) {
    if (removeCount <= 0) break;
    const filePath = join(dir, name);
    try {
      await rm(filePath, { force: true });
      modelIOCompactionStates.delete(filePath);
      removeCount -= 1;
    } catch {
      // 单个文件删除失败不阻断写入
    }
  }
}

// 仅保留文件名安全字符,其余折叠为 -,并限长避免触达 Windows 路径长度上限。
function sanitizeFileSegment(value?: string): string {
  if (!value) {
    return "";
  }
  return value
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

// storage profile 回滚删除了自定义 CLI 根模块，遗留 import 会让 adapters 无法构建。
// 这里保持历史语义：开发态写 ~/.lcode/cli/debug，生产态写 ~/.lcode/cli/rollout。
function getModelIOBaseDir(isDev: boolean): string {
  return join(homedir(), ".lcode", "cli", isDev ? "debug" : "rollout");
}

function stringifyDebugRecord(record: Record<string, unknown>): string {
  return JSON.stringify(record);
}
