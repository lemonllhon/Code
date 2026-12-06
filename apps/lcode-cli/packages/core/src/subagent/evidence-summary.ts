import type { AgentObservedFile } from "@lcode/contracts";
import type { ReadFileStateEntry, ReadFileStateMap } from "../tool/types.js";
import { projectPathApi } from "../tool/project-routing.js";

export const MAX_SUBAGENT_OBSERVED_FILES = 12;
export const MAX_PARENT_EVIDENCE_INDEX_ENTRIES = 64;

export interface SubagentEvidenceRecord extends AgentObservedFile {
  agentId: string;
  workspaceIdentity: string;
  recordedAt: Date;
}

/**
 * 从子代理的 ReadFileState 提取有界只读观察摘要。
 * 只汇总路径、范围、版本和是否修改标记，不复制正文，绝不用于满足父会话 Edit/Write 新鲜度校验。
 */
export function extractSubagentObservedFiles(
  readFileStates: ReadFileStateMap | Iterable<ReadFileStateMap>,
  options: { maxFiles?: number; workspaceRoot?: string } = {},
): AgentObservedFile[] {
  const maxFiles = Math.max(0, options.maxFiles ?? MAX_SUBAGENT_OBSERVED_FILES);
  if (maxFiles === 0) return [];
  const maps = readFileStates instanceof Map ? [readFileStates] : [...readFileStates];
  if (maps.every((map) => map.size === 0)) return [];

  const api = projectPathApi(options.workspaceRoot ?? "");
  const byPath = new Map<
    string,
    { entry: ReadFileStateEntry; modified: boolean; latestAt: number }
  >();

  for (const readFileState of maps)
    for (const entry of readFileState.values()) {
      const normalizedPath = api.normalize(entry.path);
      const key = api.sep === "\\" ? normalizedPath.toLowerCase() : normalizedPath;
      const isWrite = entry.sourceTool === "Write" || entry.sourceTool === "Edit";
      const ts = entry.readAt.getTime();
      const existing = byPath.get(key);
      if (!existing) {
        byPath.set(key, {
          entry: { ...entry, path: normalizedPath },
          modified: isWrite,
          latestAt: ts,
        });
        continue;
      }
      const modified = existing.modified || isWrite;
      const preferNext =
        ts > existing.latestAt ||
        (ts === existing.latestAt && existing.entry.isPartialView && !entry.isPartialView);
      byPath.set(key, {
        entry: preferNext ? { ...entry, path: normalizedPath } : existing.entry,
        modified,
        latestAt: Math.max(existing.latestAt, ts),
      });
    }

  return [...byPath.values()]
    .sort((left, right) => {
      if (left.modified !== right.modified) return left.modified ? -1 : 1;
      return right.latestAt - left.latestAt;
    })
    .slice(0, maxFiles)
    .map(({ entry, modified }) => ({
      file_path: entry.path,
      ...(entry.offset !== undefined && entry.offset > 0 ? { offset: entry.offset } : {}),
      ...(entry.limit !== undefined && entry.limit > 0 ? { limit: entry.limit } : {}),
      ...(entry.revisionId ? { revisionId: entry.revisionId } : {}),
      ...(modified ? { modified: true } : {}),
    }));
}

export function formatObservedFileLines(
  observedFiles: readonly AgentObservedFile[] | undefined,
): string | undefined {
  if (!observedFiles || observedFiles.length === 0) return undefined;
  return observedFiles
    .map((file) => {
      const details: string[] = [];
      if (file.offset !== undefined && file.limit !== undefined) {
        details.push(`lines ${file.offset}-${file.offset + file.limit - 1}`);
      } else if (file.offset !== undefined) {
        details.push(`from line ${file.offset}`);
      }
      if (file.revisionId) {
        const compactRev =
          file.revisionId.length > 12 ? file.revisionId.slice(0, 12) : file.revisionId;
        details.push(`rev:${compactRev}`);
      }
      const tag = file.modified ? " [modified]" : "";
      const detailText = details.length > 0 ? ` (${details.join(", ")})` : "";
      return `- ${file.file_path}${tag}${detailText}`;
    })
    .join("\n");
}

export function formatObservedFilesForModel(
  observedFiles: readonly AgentObservedFile[] | undefined,
): string | undefined {
  const body = formatObservedFileLines(observedFiles);
  if (!body) return undefined;
  return `<subagent_observed_files>\n${body}\n</subagent_observed_files>`;
}

/**
 * 父会话持有的有界只读子代理观察索引。
 * 与父 readFileState 严格隔离：仅作调查去重参考，不能授予父会话写编辑新鲜度权限。
 */
export class SubagentEvidenceIndex {
  private readonly entries = new Map<string, SubagentEvidenceRecord>();
  private readonly maxEntries: number;

  constructor(maxEntries = MAX_PARENT_EVIDENCE_INDEX_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  record(
    agentId: string,
    workspaceIdentity: string,
    files: readonly AgentObservedFile[],
    recordedAt = new Date(),
  ): void {
    const api = projectPathApi(workspaceIdentity);
    for (const file of files) {
      const pathKey = api.sep === "\\" ? file.file_path.toLowerCase() : file.file_path;
      const key = `${workspaceIdentity}\0${pathKey}`;
      // 删除再插入以维持最近使用顺序，超限时淘汰最旧条目。
      this.entries.delete(key);
      this.entries.set(key, {
        ...file,
        agentId,
        workspaceIdentity,
        recordedAt,
      });
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
    }
  }

  list(workspaceIdentity?: string): SubagentEvidenceRecord[] {
    const all = [...this.entries.values()];
    return workspaceIdentity
      ? all.filter((entry) => entry.workspaceIdentity === workspaceIdentity)
      : all;
  }

  get size(): number {
    return this.entries.size;
  }
}
