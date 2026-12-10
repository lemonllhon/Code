import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve } from "node:path";
import type { LCodeImportableSessionCandidate, SessionImportScan } from "@lcode/shared";
import { readJsonLinesFile, readJsonLinesFileHead } from "./claude-native/sessionHistoryJsonl.js";
import {
  parseCodexSession,
  parseCodexHistoryItems,
  readCodexSessionMeta,
  readCodexSessionPreviewTitle,
} from "./externalSessionImportParser.js";
import { readCodexDatabaseCatalog, readCodexDatabaseHistory } from "./codexSessionDatabase.js";
import { normalizeCodexPath, readCodexDesktopMetadata } from "./codexSessionMetadata.js";
import type { ImportedSessionSource } from "./sessionImportTypes.js";

function codexHomePath() {
  return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

export function sameImportWorkspace(left: string, right: string): boolean {
  const key = (path: string) => {
    const normalized = normalize(resolve(normalizeCodexPath(path)));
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
  codexHome = codexHomePath(),
): Promise<LCodeImportableSessionCandidate[]> {
  const [database, desktop] = await Promise.all([
    readCodexDatabaseCatalog(codexHome),
    readCodexDesktopMetadata(codexHome),
  ]);
  if (database) {
    const projects = new Map(desktop.projects);
    for (const root of database.projects) {
      const existing = projects.get(root.id);
      if (!existing)
        projects.set(root.id, {
          id: root.id,
          name: root.name,
          workspacePaths: [normalizeCodexPath(root.path)],
        });
      else if (!existing.workspacePaths.includes(normalizeCodexPath(root.path)))
        existing.workspacePaths.push(normalizeCodexPath(root.path));
    }
    const historyIds = new Set(database.historyIds);
    const candidates: LCodeImportableSessionCandidate[] = [];
    for (const row of database.sessions) {
      const workspacePath = normalizeCodexPath(row.workspacePath);
      if (
        /subagent/iu.test(row.source) ||
        (!params.includeArchived && row.archived) ||
        !isAbsolute(workspacePath) ||
        (params.modifiedSince !== undefined && row.updatedAt < params.modifiedSince) ||
        (params.workspacePath && !sameImportWorkspace(workspacePath, params.workspacePath))
      )
        continue;
      // 状态目录决定范围，不能把已删除或归档的孤立 rollout 当作当前会话。
      if (row.historyMode !== "paginated" || !historyIds.has(row.id)) {
        try {
          await access(row.sourcePath);
        } catch {
          continue;
        }
      }
      const projectId = row.projectId || desktop.assignments.get(row.id);
      candidates.push({
        provider: "codex",
        sessionId: row.id,
        workspacePath,
        sourcePath: normalizeCodexPath(row.sourcePath),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        previewTitle:
          row.name?.trim() || desktop.titles.get(row.id)?.title || row.title?.trim() || undefined,
        archived: Boolean(row.archived),
        ...(projectId && projects.has(projectId)
          ? { sourceProject: projects.get(projectId)! }
          : {}),
      });
    }
    return candidates.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, params.limit);
  }
  const files = (
    await Promise.all(
      (params.includeArchived ? ["sessions", "archived_sessions"] : ["sessions"]).map((directory) =>
        collectRollouts(join(codexHome, directory)),
      ),
    )
  ).flat();
  const candidates = new Map<string, LCodeImportableSessionCandidate>();
  for (const sourcePath of files) {
    try {
      const info = await stat(sourcePath);
      const records = await readJsonLinesFileHead(sourcePath, 32);
      const meta = readCodexSessionMeta(records);
      if (
        !meta ||
        !isAbsolute(meta.workspacePath) ||
        (params.workspacePath && !sameImportWorkspace(meta.workspacePath, params.workspacePath))
      )
        continue;
      const index = desktop.titles.get(meta.sessionId);
      const updatedAt = index?.updatedAt ?? Math.trunc(info.mtimeMs);
      if (params.modifiedSince !== undefined && updatedAt < params.modifiedSince) continue;
      const projectId = desktop.assignments.get(meta.sessionId);
      const candidate: LCodeImportableSessionCandidate = {
        ...meta,
        provider: "codex",
        sourcePath,
        updatedAt,
        previewTitle: index?.title || readCodexSessionPreviewTitle(records),
        ...(projectId && desktop.projects.has(projectId)
          ? { sourceProject: desktop.projects.get(projectId)! }
          : {}),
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

export async function readCodexImportSource(
  candidate: LCodeImportableSessionCandidate,
  codexHome = codexHomePath(),
): Promise<ImportedSessionSource> {
  const history = await readCodexDatabaseHistory(codexHome, candidate.sessionId);
  const source: ImportedSessionSource = history.length
    ? {
        provider: "codex" as const,
        sessionId: candidate.sessionId,
        workspacePath: candidate.workspacePath,
        sourcePath: candidate.sourcePath,
        migrationSource: "codex" as const,
        createdAt: candidate.createdAt ?? candidate.updatedAt,
        updatedAt: candidate.updatedAt,
        messages: parseCodexHistoryItems(history),
      }
    : parseCodexSession(
        await readJsonLinesFile(candidate.sourcePath),
        candidate.sourcePath,
        candidate.updatedAt,
      );
  if (
    source.sessionId !== candidate.sessionId ||
    !sameImportWorkspace(source.workspacePath, candidate.workspacePath)
  )
    throw new Error("Codex session changed during import");
  return {
    ...source,
    workspacePath: candidate.workspacePath,
    title: candidate.previewTitle || source.title,
    createdAt: candidate.createdAt || source.createdAt,
    updatedAt: candidate.updatedAt,
  };
}
