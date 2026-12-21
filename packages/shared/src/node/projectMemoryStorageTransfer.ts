import { createHash, randomUUID } from "node:crypto";
import { lstat, open, opendir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  isMemoryStoragePermissionError,
  memoryStorageErrorCode,
  MemoryStorageDirectories,
  ProjectMemoryStorageError,
  publishMemoryStorageFile,
  readMemoryStorageFile,
} from "./projectMemoryStorageIO.js";

export const FILE_LIMIT = 256;
const SCAN_LIMIT = 1024;
const DEPTH_LIMIT = 8;
const FILE_BYTES = 256 * 1024;
const TOTAL_BYTES = 16 * 1024 * 1024;

type MemoryFile = { name: string; bytes: Buffer };

async function sourceFiles(
  rootDir: string,
  directories: MemoryStorageDirectories,
): Promise<MemoryFile[]> {
  const files: MemoryFile[] = [];
  let scanned = 0;
  let totalBytes = 0;
  const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
    await directories.chain(directory);
    const stream = await opendir(directory);
    for await (const entry of stream) {
      if (++scanned > SCAN_LIMIT) throw new ProjectMemoryStorageError("budget_exceeded");
      const path = join(directory, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw new ProjectMemoryStorageError("invalid_path");
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (info.isDirectory()) {
        if (depth >= DEPTH_LIMIT) throw new ProjectMemoryStorageError("budget_exceeded");
        await walk(path, name, depth + 1);
      } else if (entry.name.endsWith(".md")) {
        if (
          !info.isFile() ||
          name.length > 240 ||
          name
            .split("/")
            .some(
              (part) =>
                /[. ]$|[<>:"|?*\\]/u.test(part) ||
                [...part].some((char) => char.charCodeAt(0) < 32) ||
                /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part),
            )
        )
          throw new ProjectMemoryStorageError("invalid_path");
        if (files.length >= FILE_LIMIT) throw new ProjectMemoryStorageError("budget_exceeded");
        const bytes = await readMemoryStorageFile(path, FILE_BYTES, directories);
        if (!bytes) throw new ProjectMemoryStorageError("invalid_path");
        if ((totalBytes += bytes.length) > TOTAL_BYTES)
          throw new ProjectMemoryStorageError("budget_exceeded");
        files.push({ name, bytes });
      }
    }
  };
  await walk(rootDir, "", 0);
  return files.sort((left, right) => left.name.localeCompare(right.name));
}

function fingerprint(file: MemoryFile): string {
  return createHash("sha256").update(file.name).update("\0").update(file.bytes).digest("hex");
}

// 回退前已在本机留下的旧副本，不能在项目恢复可写时复活已删除的记忆。
// 只记有界文件摘要，不另存正文、索引副本或状态数据。
export async function memoryFileBaseline(rootDir: string, directories: MemoryStorageDirectories) {
  return (await sourceFiles(rootDir, directories)).map(fingerprint);
}

async function checkIdleSource(rootDir: string, directories: MemoryStorageDirectories) {
  const state = join(dirname(rootDir), "memory-state");
  try {
    await directories.chain(state);
    const info = await lstat(join(state, "writer.lock"));
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new ProjectMemoryStorageError("invalid_path");
    throw new Error("Project Memory source is being written");
  } catch (error) {
    if (memoryStorageErrorCode(error) !== "ENOENT") throw error;
  }
}

// 只读来源不能建 writer.lock。对同一目录固定身份，前后检查写入者并核验两次快照。
// 先收集完整来源，再由目标的 writer 锁保护发布；来源不可读时不动源文件。
async function readOnlyFiles(rootDir: string): Promise<MemoryFile[] | undefined> {
  const directories = new MemoryStorageDirectories();
  try {
    try {
      await directories.chain(rootDir);
    } catch (error) {
      if (memoryStorageErrorCode(error) === "ENOENT") return [];
      throw error;
    }
    await checkIdleSource(rootDir, directories);
    const files = await sourceFiles(rootDir, directories);
    const after = await memoryFileBaseline(rootDir, directories);
    await checkIdleSource(rootDir, directories);
    await directories.validate();
    if (after.length !== files.length || files.some((file, i) => fingerprint(file) !== after[i]))
      throw new Error("Project Memory source changed during read-only transfer");
    return files;
  } catch (error) {
    if (isMemoryStoragePermissionError(error)) return undefined;
    throw error;
  }
}

function topicDigest(file: MemoryFile): string | undefined {
  if (file.name.toLowerCase() === "memory.md") return undefined;
  return createHash("sha256").update(file.bytes).digest("hex");
}

// 切换或补齐时同一内容可能已换名。索引和显式引用不能被去重成悬空链接。
function referencedTopics(files: MemoryFile[]) {
  const names = new Set<string>();
  for (const file of files) {
    for (const match of file.bytes
      .toString("utf8")
      .matchAll(/\]\(<?([^\r\n)]{1,2160}?\.md)(?=[>#?\s)])/giu)) {
      const target = match[1]!;
      try {
        names.add(basename(decodeURIComponent(target)).toLowerCase());
      } catch {
        names.add(basename(target).toLowerCase());
      }
    }
  }
  return names;
}

export async function copyMemoryFiles(
  source: string,
  rootDir: string,
  directories: MemoryStorageDirectories,
  options: { readOnly?: boolean; skip?: readonly string[]; imported?: string[] } = {},
) {
  const files = options.readOnly
    ? await readOnlyFiles(source)
    : await sourceFiles(source, directories);
  if (!files) return undefined;
  const skip = new Set(options.skip);
  const existing = files.length ? await sourceFiles(rootDir, directories) : [];
  const names = new Set(existing.map((file) => file.name));
  const topics = new Set(existing.map(topicDigest));
  const references = referencedTopics([...existing, ...files]);
  const referenced = (file: MemoryFile) => references.has(basename(file.name).toLowerCase());
  // 同一来源内先保留有链接的文件，防止先复制未引用的同内容别名。
  files.sort((a, b) => Number(referenced(b)) - Number(referenced(a)));
  let copiedCount = 0;
  let conflictCount = 0;
  for (const file of files) {
    if (skip.size && skip.has(fingerprint(file))) continue;
    const digest = topicDigest(file);
    if (digest && topics.has(digest) && !names.has(file.name) && !referenced(file)) continue;
    const target = join(rootDir, ...file.name.split("/"));
    await directories.chain(dirname(target), true);
    let current = await readMemoryStorageFile(target, FILE_BYTES, directories);
    if (!current && (await publishMemoryStorageFile(target, file.bytes, directories))) {
      copiedCount++;
      if (digest) topics.add(digest);
      options.imported?.push(fingerprint(file));
    } else {
      current ??= await readMemoryStorageFile(target, FILE_BYTES, directories);
      if (!current || !current.equals(file.bytes)) conflictCount++;
    }
  }
  return { copiedCount, conflictCount };
}

// 已有 memory 目录与旁边的 memory-state 可能权限不同。Windows 的 access(W_OK)
// 不足以确认目录 ACL，使用排他创建并立即移除空探针，避免误认只读目录为可写。
export async function verifyMemoryWritable(rootDir: string, directories: MemoryStorageDirectories) {
  await directories.validate();
  const path = join(rootDir, `.lcode-memory-probe-${randomUUID()}.tmp`);
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.close();
  } finally {
    await directories.validate();
    await unlink(path);
  }
}
