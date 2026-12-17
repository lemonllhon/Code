import { lstat, readFile, readlink } from "node:fs/promises";
import { extname, resolve } from "node:path";

export const GIT_MAX_STATUS_STDOUT_BYTES = 1024 * 1024;
export const GIT_MAX_DIRTY_STATUS_ENTRIES = 5_000;
export const GIT_MAX_INDEX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
export const GIT_MAX_PRE_CAPTURE_FILE_BYTES = 512 * 1024;
export const GIT_MAX_PRE_CAPTURE_TOTAL_BYTES = 4 * 1024 * 1024;
export const GIT_MAX_PRE_CAPTURE_FILES = 128;
export const GIT_MAX_TEXT_DIFF_FILE_BYTES = 2 * 1024 * 1024;
export const GIT_MAX_SCOPED_DIFF_CANDIDATES = 400;
const LSTAT_BATCH_CONCURRENCY = 32;

/**
 * 明确无行级 diff 语义的二进制/音视频/图像/字体/归档/模型/数据库扩展名。
 * 注意：严禁将 .ts / .mts / .cts（TypeScript）误加入媒体扩展名集合！
 */
const KNOWN_BINARY_OR_MEDIA_EXTENSIONS = new Set(
  [
    "3gp aac avi flac flv m2ts m4a m4v mkv mov mp3 mp4 mpeg mpg ogg opus wav webm wma wmv",
    "ai avif bmp eot gif heic ico jpeg jpg otf png psd sketch tif tiff ttf webp woff woff2",
    "7z apk asar bz2 deb dmg gz ipa iso lz4 msi pkg rar rpm tar tgz vsix xz zip zst",
    "a arrow bin ckpt class db dll doc docx dylib exe feather gguf h5 hdf5 jar lib mdb o obj onnx parquet pdb pdf ppt pptx pt pth pyc safetensors so sqlite sqlite3 war wasm xls xlsx",
  ]
    .join(" ")
    .split(" ")
    .map((ext) => `.${ext}`),
);

export interface ParsedGitStatusRecord {
  relativePath: string;
  x: string;
  xy: string;
  y: string;
}

export interface WorktreeEntryFingerprint {
  ctimeNs: bigint;
  exists: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
  mode: bigint;
  mtimeNs: bigint;
  preContent?: Buffer;
  relativePath: string;
  size: number;
  symlinkTarget?: string;
  xy: string;
}

export interface ClassifiedChangedPaths {
  directEntries: Array<{
    additions: number;
    binary: boolean;
    deletions: number;
    path: string;
    relativePath: string;
  }>;
  smallTextChangedPaths: string[];
}

export function isBinaryOrMediaShadowPath(relativePath: string): boolean {
  const ext = extname(relativePath).toLowerCase();
  return ext.length > 0 && KNOWN_BINARY_OR_MEDIA_EXTENSIONS.has(ext);
}

export function isOversizedForShadowTextDiff(sizeBytes: number): boolean {
  return sizeBytes > GIT_MAX_TEXT_DIFF_FILE_BYTES;
}

function isExcludedRelativePath(
  relativePath: string,
  excludes: readonly string[],
  excludedPrefixes: readonly string[],
): boolean {
  for (const ex of excludes) {
    if (relativePath === ex || relativePath.startsWith(`${ex}/`)) {
      return true;
    }
  }
  for (const prefix of excludedPrefixes) {
    if (relativePath.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

/**
 * 解析 `git status --porcelain=v1 -z -uall --no-renames` 输出。
 * 仅提取工作区与 .git/index 存在差异的条目（`??` 未跟踪或 `Y !== " "` 未暂存工作区修改/删除）。
 * 已暂存且工作区干净的条目（如 `M `）由 `.git/index` 字节快照直接覆盖，无需重复 lstat。
 */
export function parseGitStatusPorcelainV1Z(
  output: string,
  excludes: readonly string[] = [],
  excludedPrefixes: readonly string[] = [],
): ParsedGitStatusRecord[] {
  if (!output) return [];
  const tokens = output.split("\0");
  if (tokens.at(-1) !== "") {
    throw new Error("git status porcelain output is not NUL-terminated");
  }
  tokens.pop();

  const records: ParsedGitStatusRecord[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.length < 4 || token[2] !== " ") continue;
    const x = token[0]!;
    const y = token[1]!;
    const xy = `${x}${y}`;
    let rawPath = token.slice(3);
    if (x === "R" || x === "C") {
      // 虽已传 --no-renames，仍防御性消费可能出现的旧路径 token，确保偏移永不错位。
      index += 1;
    }
    if (xy === "!!") continue;
    if (rawPath.length > 1 && rawPath.endsWith("/")) {
      rawPath = rawPath.slice(0, -1);
    }
    if (!rawPath || isExcludedRelativePath(rawPath, excludes, excludedPrefixes)) continue;
    if (xy !== "??" && y === " ") continue;
    records.push({ relativePath: rawPath, x, xy, y });
  }
  return records;
}

export async function captureWorktreeEntryMap(input: {
  capturePreContent: boolean;
  records: readonly ParsedGitStatusRecord[];
  repoRoot: string;
}): Promise<Map<string, WorktreeEntryFingerprint>> {
  const result = new Map<string, WorktreeEntryFingerprint>();
  let preCapturedBytes = 0;
  let preCapturedCount = 0;

  for (let offset = 0; offset < input.records.length; offset += LSTAT_BATCH_CONCURRENCY) {
    const slice = input.records.slice(offset, offset + LSTAT_BATCH_CONCURRENCY);
    const batch = await Promise.all(
      slice.map(async (record): Promise<WorktreeEntryFingerprint> => {
        if (record.y === "D") {
          return {
            ctimeNs: 0n,
            exists: false,
            isDirectory: false,
            isSymbolicLink: false,
            mode: 0n,
            mtimeNs: 0n,
            relativePath: record.relativePath,
            size: 0,
            xy: record.xy,
          };
        }
        const absPath = resolve(input.repoRoot, record.relativePath);
        let stats;
        try {
          stats = await lstat(absPath, { bigint: true });
        } catch (lstatIgnored) {
          // 并发删除或瞬时消失的文件按不存在记录指纹。
          void lstatIgnored;
          return {
            ctimeNs: 0n,
            exists: false,
            isDirectory: false,
            isSymbolicLink: false,
            mode: 0n,
            mtimeNs: 0n,
            relativePath: record.relativePath,
            size: 0,
            xy: record.xy,
          };
        }

        const size = Number(stats.size);
        const isSymbolicLink = stats.isSymbolicLink();
        const isDirectory = stats.isDirectory();
        let symlinkTarget: string | undefined;
        if (isSymbolicLink) {
          try {
            symlinkTarget = await readlink(absPath, "utf8");
          } catch (readlinkIgnored) {
            // 符号链接在采样瞬间被替换或移除时保留基础 stat 指纹。
            void readlinkIgnored;
          }
        }

        return {
          ctimeNs: stats.ctimeNs,
          exists: true,
          isDirectory,
          isSymbolicLink,
          mode: stats.mode,
          mtimeNs: stats.mtimeNs,
          relativePath: record.relativePath,
          size,
          ...(symlinkTarget !== undefined ? { symlinkTarget } : {}),
          xy: record.xy,
        };
      }),
    );

    for (const entry of batch) {
      if (
        input.capturePreContent &&
        entry.exists &&
        !entry.isDirectory &&
        !entry.isSymbolicLink &&
        entry.size <= GIT_MAX_PRE_CAPTURE_FILE_BYTES &&
        !isBinaryOrMediaShadowPath(entry.relativePath) &&
        preCapturedCount < GIT_MAX_PRE_CAPTURE_FILES &&
        preCapturedBytes + entry.size <= GIT_MAX_PRE_CAPTURE_TOTAL_BYTES
      ) {
        let buf: Buffer | null = null;
        try {
          buf = await readFile(resolve(input.repoRoot, entry.relativePath));
        } catch (readPreContentIgnored) {
          // 采样瞬间文件被移除或锁定时退化为仅元数据指纹，不影响主轮命令执行。
          void readPreContentIgnored;
        }
        if (
          buf &&
          buf.byteLength <= GIT_MAX_PRE_CAPTURE_FILE_BYTES &&
          preCapturedBytes + buf.byteLength <= GIT_MAX_PRE_CAPTURE_TOTAL_BYTES
        ) {
          entry.preContent = buf;
          preCapturedBytes += buf.byteLength;
          preCapturedCount += 1;
        }
      }
      result.set(entry.relativePath, entry);
    }
  }

  return result;
}

export function hasWorktreeEntryChanged(
  before: WorktreeEntryFingerprint | undefined,
  after: WorktreeEntryFingerprint | undefined,
): boolean {
  if (!before && !after) return false;
  if (!before || !after) return true;
  if (before.exists !== after.exists) return true;
  if (!before.exists && !after.exists) return false;
  if (before.isDirectory !== after.isDirectory || before.isSymbolicLink !== after.isSymbolicLink) {
    return true;
  }
  if (before.isSymbolicLink) {
    return before.symlinkTarget !== after.symlinkTarget;
  }
  return (
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs ||
    before.mode !== after.mode
  );
}

export async function classifyChangedWorktreePaths(input: {
  afterEntries: ReadonlyMap<string, WorktreeEntryFingerprint>;
  beforeEntries: ReadonlyMap<string, WorktreeEntryFingerprint>;
  extraChangedPaths?: ReadonlySet<string>;
  repoRoot: string;
}): Promise<ClassifiedChangedPaths> {
  const candidates = new Set<string>();
  for (const [relPath, before] of input.beforeEntries) {
    if (hasWorktreeEntryChanged(before, input.afterEntries.get(relPath))) {
      candidates.add(relPath);
    }
  }
  for (const [relPath, after] of input.afterEntries) {
    if (!input.beforeEntries.has(relPath) && hasWorktreeEntryChanged(undefined, after)) {
      candidates.add(relPath);
    }
  }
  if (input.extraChangedPaths) {
    for (const relPath of input.extraChangedPaths) {
      if (relPath) candidates.add(relPath);
    }
  }

  const directEntries: ClassifiedChangedPaths["directEntries"] = [];
  const smallTextChangedPaths: string[] = [];

  for (const relPath of Array.from(candidates).sort()) {
    if (
      directEntries.length + smallTextChangedPaths.length >=
      GIT_MAX_SCOPED_DIFF_CANDIDATES
    ) {
      break;
    }
    const before = input.beforeEntries.get(relPath);
    const after = input.afterEntries.get(relPath);
    let currentSize = after?.exists ? after.size : 0;
    let currentIsDirectory = after?.isDirectory ?? false;
    if (!after && input.extraChangedPaths?.has(relPath)) {
      let diskStat = null;
      try {
        diskStat = await lstat(resolve(input.repoRoot, relPath));
      } catch (missingAfterCommitIgnored) {
        // Bash 内执行 git rm + git commit 删除该文件时，磁盘不存在属于正常删除态。
        void missingAfterCommitIgnored;
      }
      if (diskStat) {
        currentSize = diskStat.size;
        currentIsDirectory = diskStat.isDirectory();
      }
    }

    const maxObservedSize = Math.max(before?.size ?? 0, currentSize);
    const isBinaryOrOversized =
      currentIsDirectory ||
      before?.isDirectory === true ||
      isBinaryOrMediaShadowPath(relPath) ||
      isOversizedForShadowTextDiff(maxObservedSize);

    if (isBinaryOrOversized) {
      directEntries.push({
        additions: 0,
        binary: true,
        deletions: 0,
        path: resolve(input.repoRoot, relPath),
        relativePath: relPath,
      });
      continue;
    }

    if (before?.exists && !before.isSymbolicLink && before.preContent === undefined) {
      // 该文件在 Bash 前已处于未暂存/未跟踪态但超出内存预抓取预算，直接记录变更文件条目避免虚增历史行数。
      directEntries.push({
        additions: 0,
        binary: false,
        deletions: 0,
        path: resolve(input.repoRoot, relPath),
        relativePath: relPath,
      });
      continue;
    }

    smallTextChangedPaths.push(relPath);
  }

  return { directEntries, smallTextChangedPaths };
}
