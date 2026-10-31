import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve } from "node:path";
import type { LCodeImportableSessionCandidate, SessionImportScan } from "@lcode/shared";
import { readJsonLinesFileHead } from "./claude-native/sessionHistoryJsonl.js";
import {
  readCodexSessionMeta,
  readCodexSessionPreviewTitle,
} from "./externalSessionImportParser.js";

export function sameImportWorkspace(left: string, right: string): boolean {
  const key = (path: string) => {
    const normalized = normalize(resolve(path));
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  };
  return key(left) === key(right);
}

async function collectRollouts(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const paths: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) paths.push(...(await collectRollouts(join(directory, entry.name))));
    else if (entry.isFile() && entry.name.endsWith(".jsonl"))
      paths.push(join(directory, entry.name));
  }
  return paths;
}

export async function scanCodexSessions(
  params: SessionImportScan,
  codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"),
): Promise<LCodeImportableSessionCandidate[]> {
  const files = (
    await Promise.all(
      ["sessions", "archived_sessions"].map((directory) =>
        collectRollouts(join(codexHome, directory)),
      ),
    )
  ).flat();
  const candidates = new Map<string, LCodeImportableSessionCandidate>();
  for (const sourcePath of files) {
    try {
      const info = await stat(sourcePath);
      if (params.modifiedSince !== undefined && info.mtimeMs < params.modifiedSince) continue;
      const records = await readJsonLinesFileHead(sourcePath, 32);
      const meta = readCodexSessionMeta(records);
      if (
        !meta ||
        !isAbsolute(meta.workspacePath) ||
        (params.workspacePath && !sameImportWorkspace(meta.workspacePath, params.workspacePath))
      )
        continue;
      const candidate: LCodeImportableSessionCandidate = {
        ...meta,
        provider: "codex",
        sourcePath,
        updatedAt: Math.trunc(info.mtimeMs),
        previewTitle: readCodexSessionPreviewTitle(records),
      };
      const key = meta.sessionId;
      if ((candidates.get(key)?.updatedAt ?? -1) < candidate.updatedAt)
        candidates.set(key, candidate);
    } catch {
      // 单个日志损坏/扫描期间被移动不影响其它历史，导入时仍重新校验完整文件。
    }
  }
  return [...candidates.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, params.limit);
}
