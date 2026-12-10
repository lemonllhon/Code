import { localProjectPathKey, type LCodeImportableSessionCandidate } from "@lcode/shared";
import { getPathLeaf } from "@/shared/lib/path.js";

export interface SessionMigrationGroup {
  key: string;
  label: string;
  workspacePaths: string[];
  sessionIds: string[];
  sessionCount: number;
}

export function groupSessionMigrationCandidates(
  candidates: readonly LCodeImportableSessionCandidate[],
): SessionMigrationGroup[] {
  const groups = new Map<string, SessionMigrationGroup>();
  for (const candidate of candidates) {
    // 项目身份不能从 cwd 推导：多目录项目应一起选择，共用目录的不同项目不能串选。
    const key = JSON.stringify(
      candidate.sourceProject
        ? [candidate.provider, "project", candidate.sourceProject.id]
        : [candidate.provider, "workspace", localProjectPathKey(candidate.workspacePath)],
    );
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        label: candidate.sourceProject?.name || getPathLeaf(candidate.workspacePath),
        workspacePaths: [],
        sessionIds: [],
        sessionCount: 0,
      };
      groups.set(key, group);
    }
    for (const path of [
      ...(candidate.sourceProject?.workspacePaths ?? []),
      candidate.workspacePath,
    ]) {
      if (
        !group.workspacePaths.some(
          (existing) => localProjectPathKey(existing) === localProjectPathKey(path),
        )
      )
        group.workspacePaths.push(path);
    }
    if (!group.sessionIds.includes(candidate.sessionId)) group.sessionIds.push(candidate.sessionId);
    group.sessionCount = group.sessionIds.length;
  }
  return [...groups.values()].sort((a, b) => b.sessionCount - a.sessionCount);
}
