import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import {
  MAX_SKILL_SCAN_DEPTH,
  createExtensionSecurityScanner,
  isIgnoredOsMetadataEntry,
  shouldWalkSkillDirectoryEntry,
  type ExtensionSecurityReport,
  type ExtensionSecurityScanMode,
} from "@lcode/shared";

export interface ScanExtensionDirectoryOptions {
  mode?: ExtensionSecurityScanMode;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

const DEFAULT_MAX_FILES = 256;
const DEFAULT_MAX_FILE_BYTES = 1_048_576;
const DEFAULT_MAX_TOTAL_BYTES = 8_388_608;
const MAX_CACHE_ENTRIES = 512;

interface CollectedFile {
  relPath: string;
  absPath: string;
  size: number;
  mtimeMs: number;
}

const scanCache = new Map<string, { fingerprint: string; report: ExtensionSecurityReport }>();

function isPathInsideRoot(canonicalRoot: string, targetPath: string): boolean {
  const rel = relative(canonicalRoot, targetPath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function collectFiles(
  canonicalRoot: string,
  maxFiles: number,
  maxFileBytes: number,
): Promise<CollectedFile[]> {
  const files: CollectedFile[] = [];
  const visitedDirs = new Set<string>([canonicalRoot]);
  const queue: Array<{ dir: string; depth: number }> = [{ dir: canonicalRoot, depth: 0 }];

  while (queue.length > 0 && files.length < maxFiles) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      if (isIgnoredOsMetadataEntry(entry.name)) continue;
      const fullPath = join(current.dir, entry.name);
      let st;
      try {
        st = await lstat(fullPath);
      } catch {
        continue;
      }
      let targetPath = fullPath;
      if (st.isSymbolicLink()) {
        try {
          targetPath = await realpath(fullPath);
          if (!isPathInsideRoot(canonicalRoot, targetPath)) continue;
          st = await lstat(targetPath);
        } catch {
          continue;
        }
      }
      if (st.isDirectory()) {
        if (current.depth >= MAX_SKILL_SCAN_DEPTH) continue;
        if (!shouldWalkSkillDirectoryEntry(entry.name)) continue;
        if (!visitedDirs.has(targetPath)) {
          visitedDirs.add(targetPath);
          queue.push({ dir: targetPath, depth: current.depth + 1 });
        }
        continue;
      }
      if (!st.isFile() || st.size > maxFileBytes) continue;
      const relPath = relative(canonicalRoot, fullPath).replaceAll("\\", "/");
      if (!relPath || relPath.startsWith("..")) continue;
      files.push({ relPath, absPath: targetPath, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}

function setCachedReport(key: string, fingerprint: string, report: ExtensionSecurityReport): void {
  if (scanCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = scanCache.keys().next().value;
    if (oldest !== undefined) scanCache.delete(oldest);
  }
  scanCache.set(key, { fingerprint, report });
}

export function clearExtensionSecurityScanCache(): void {
  scanCache.clear();
}

export async function scanExtensionDirectory(
  rootDir: string,
  options?: ScanExtensionDirectoryOptions,
): Promise<ExtensionSecurityReport | undefined> {
  const mode = options?.mode ?? "skill";
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;

  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(rootDir);
  } catch {
    return undefined;
  }

  const collected = await collectFiles(canonicalRoot, maxFiles, maxFileBytes);
  const fingerprint = collected
    .map((f) => `${f.relPath}:${f.size}:${Math.trunc(f.mtimeMs)}`)
    .join("|");
  const cacheKey = `${mode}\0${canonicalRoot}`;
  const cached = scanCache.get(cacheKey);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.report;
  }

  const scanner = createExtensionSecurityScanner({ mode });
  let totalBytes = 0;
  for (const file of collected) {
    if (totalBytes + file.size > maxTotalBytes) break;
    const scanOne = async () => {
      const content = await readFile(file.absPath);
      totalBytes += content.byteLength;
      scanner.addFile(file.relPath, content);
    };
    try {
      await scanOne();
    } catch (_fileReadFailed) {
      // 单文件读取失败跳过，不阻断同目录其余文件的安全审计。
    }
  }
  const report = scanner.report();
  setCachedReport(cacheKey, fingerprint, report);
  return report;
}
