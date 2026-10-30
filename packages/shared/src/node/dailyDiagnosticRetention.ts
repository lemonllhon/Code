import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

export interface DiagnosticCleanupResult {
  deletedFiles: string[];
  failedFiles: string[];
  scannedFiles: number;
}

export function formatLocalDiagnosticDay(date: Date): string {
  return [
    date.getFullYear().toString().padStart(4, "0"),
    (date.getMonth() + 1).toString().padStart(2, "0"),
    date.getDate().toString().padStart(2, "0"),
  ].join("-");
}

const DIAGNOSTIC_EXTENSION =
  /(?:\.log(?:\.\d+)?|\.(?:jsonl|ndjson|dmp|ips|crash|hang|cpuprofile|heapprofile|heapsnapshot)|\.dmp\.json)$/i;
const DAILY_LOG_NAME = /^(?:lcode-)?(\d{4})-(\d{2})-(\d{2})\.(?:log|jsonl)$/;
const MAX_SCAN_DEPTH = 4;

/** 只枚举调用方指定的诊断目录，不删除目录、不跟随链接，不处理普通 JSON 或业务数据。 */
export async function cleanupDiagnosticFiles(options: {
  directory: string;
  now?: Date;
  recursive?: boolean;
  matches?: (name: string) => boolean;
}): Promise<DiagnosticCleanupResult> {
  const now = options.now ?? new Date();
  const today = formatLocalDiagnosticDay(now);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const result: DiagnosticCleanupResult = { deletedFiles: [], failedFiles: [], scannedFiles: 0 };
  const walk = async (directory: string, depth: number): Promise<void> => {
    try {
      const root = await lstat(directory);
      if (root.isSymbolicLink()) return;
      if (!root.isDirectory()) {
        result.failedFiles.push(directory);
        return;
      }
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = join(directory, entry.name);
        if (entry.isDirectory() && options.recursive && depth < MAX_SCAN_DEPTH) {
          await walk(file, depth + 1);
          continue;
        }
        if (
          !entry.isFile() ||
          !(options.matches?.(entry.name) ?? DIAGNOSTIC_EXTENSION.test(entry.name))
        )
          continue;
        result.scannedFiles += 1;
        try {
          const before = await lstat(file);
          if (!before.isFile() || before.isSymbolicLink()) continue;
          const match = DAILY_LOG_NAME.exec(entry.name);
          const parsed =
            match && new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
          const namedDay =
            match &&
            parsed &&
            formatLocalDiagnosticDay(parsed) === `${match[1]}-${match[2]}-${match[3]}`
              ? formatLocalDiagnosticDay(parsed)
              : undefined;
          if (namedDay ? namedDay >= today : before.mtimeMs >= start) continue;
          // 枚举后其他 owner 可能已经续写；不能把今天刚更新的活动文件按旧 stat 删除。
          const current = await lstat(file);
          if (
            !current.isFile() ||
            current.ino !== before.ino ||
            current.dev !== before.dev ||
            current.mtimeMs !== before.mtimeMs ||
            current.size !== before.size
          )
            continue;
          await unlink(file);
          result.deletedFiles.push(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.failedFiles.push(file);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.failedFiles.push(directory);
    }
  };
  await walk(options.directory, 0);
  return result;
}

/** 每个写盘 owner 持有一个队列；首写/跨天清理和 append 必须经过同一 admission。 */
export function createDailyDiagnosticQueue(options: {
  cleanup: (now: Date) => Promise<boolean>;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  let preparedDay: string | undefined;
  let pending = Promise.resolve();
  return {
    run(
      write: (date: Date) => Promise<void>,
      policy?: { preserveAcrossDays?: boolean },
    ): Promise<void> {
      const acceptedDay = formatLocalDiagnosticDay(now());
      const operation = pending.then(async () => {
        const date = now();
        const day = formatLocalDiagnosticDay(date);
        if (!policy?.preserveAcrossDays && acceptedDay !== day) return;
        if (preparedDay !== day && (await options.cleanup(date))) preparedDay = day;
        // 清理 IO 自身也可能跨过午夜，旧入队条目不得在新一天复活旧文件。
        if (!policy?.preserveAcrossDays && formatLocalDiagnosticDay(now()) !== day) return;
        await write(date);
      });
      pending = operation.catch(() => {});
      return operation;
    },
    flush(): Promise<void> {
      return pending;
    },
  };
}
