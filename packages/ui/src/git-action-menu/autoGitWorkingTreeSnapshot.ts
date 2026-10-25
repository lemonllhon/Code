import { gitWorkingTreeFingerprintResultSchema } from "@lcode/shared";
import type { IGitService } from "@lcode/services";

type GitSnapshotReader = Pick<IGitService, "refresh" | "getDiff" | "getWorkingTreeFingerprint">;

export interface GitWorkingTreeSnapshot {
  strategy?: "legacy" | "batch-v1";
  entries: ReadonlyMap<string, { path: string; fingerprint: string }>;
}

export async function captureGitWorkingTreeSnapshot(
  gitService: GitSnapshotReader,
  workspacePath: string,
  workspaceIdentity?: string,
): Promise<GitWorkingTreeSnapshot | null> {
  const refreshed = await gitService.refresh({
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  if (!refreshed.summary.isGitAvailable || !refreshed.summary.isRepository) return null;

  if (refreshed.workingTreeFingerprintVersion === 1) {
    if (!gitService.getWorkingTreeFingerprint) return null;
    // RPC 代理总会生成方法，不能凭 typeof 判断旧 Host 能力；业务失败也不能触发第二次全量读取。
    const parsed = gitWorkingTreeFingerprintResultSchema.safeParse(
      await gitService.getWorkingTreeFingerprint({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      }),
    );
    if (!parsed.success || parsed.data.status !== "available") return null;
    const entries = new Map(
      parsed.data.entries.map((entry) => [
        JSON.stringify([entry.section, entry.repoRelativePath]),
        { path: entry.path, fingerprint: entry.fingerprint },
      ]),
    );
    if (entries.size !== parsed.data.entries.length) return null;
    return { strategy: "batch-v1", entries };
  }

  const files = [...refreshed.unstagedChanges, ...refreshed.stagedChanges];
  const entries: Array<readonly [string, { path: string; fingerprint: string }]> = [];
  let next = 0;
  let unavailable = false;
  const readNext = async () => {
    while (next < files.length) {
      const file = files[next++]!;
      const key = JSON.stringify([file.section, file.repoRelativePath || file.path]);
      // 修复依据：工作流/子 Agent 的写入可能不进入主轮次摘要；单看增删行数又会漏掉等量改写。
      // 执行前后比较目标 Host 提供的 Git diff，不把任务开始前的脏文件误归给本次任务。
      const diff = await gitService.getDiff({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        path: file.path,
        sourceId: file.isStaged ? "staged" : "unstaged",
      });
      if (diff.availability === "unavailable" || diff.availability === "truncated")
        unavailable = true;
      entries.push([
        key,
        {
          path: file.path,
          fingerprint: JSON.stringify([
            file.kind,
            file.added,
            file.removed,
            file.isUntracked,
            file.isConflicted,
            diff.availability,
            diff.patch,
            diff.afterContent,
          ]),
        },
      ] as const);
    }
  };
  // 旧端保持语义，但不再同时发出上百个 diff RPC。
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, readNext));
  return unavailable ? null : { strategy: "legacy", entries: new Map(entries) };
}

export function changedGitPathsSinceSnapshot(
  baseline: GitWorkingTreeSnapshot | null,
  final: GitWorkingTreeSnapshot | null,
): string[] {
  if (!baseline || !final) return [];
  if ((baseline.strategy ?? "legacy") !== (final.strategy ?? "legacy")) return [];
  return Array.from(
    new Set(
      [...final.entries].flatMap(([key, entry]) =>
        baseline.entries.get(key)?.fingerprint === entry.fingerprint ? [] : [entry.path],
      ),
    ),
  ).sort();
}
