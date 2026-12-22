import { structuredPatch } from "diff";
import type { DiffHunk, TurnFileChangeSummary } from "../deps.js";
import type { RuntimeTurnFileChangeEntry, RuntimeTurnFileChangeMap } from "../types.js";

const DIFF_TIMEOUT_MS = 5_000;
const WAIT_DIFF_TIMEOUT_MS = 3;
type FileStat = { additions: number; deletions: number };
// 等待期只保留精确差异。弱键跟随当轮快照回收，且同一个 entry 发生原地改写时必须失效。
const preparedStats = new WeakMap<RuntimeTurnFileChangeEntry, FileStat | null>();

export function prepareTurnFileStat(entry: RuntimeTurnFileChangeEntry): FileStat | undefined {
  if (entry.provenance === "git_turn_diff")
    return { additions: entry.fallbackAdditions, deletions: entry.fallbackDeletions };
  if (entry.afterContent === undefined) return undefined;
  const cached = preparedStats.get(entry);
  if (cached !== undefined) return cached ?? undefined;
  const stat = diffLineStat(
    entry.beforeContent ?? "",
    entry.afterContent,
    entry.path,
    WAIT_DIFF_TIMEOUT_MS,
  );
  // null 仅阻止相同快照在后续请求中反复耗尽短预算，终态仍走原有完整计算。
  preparedStats.set(entry, stat ?? null);
  return stat;
}

export function recordTurnFileChange(
  changes: RuntimeTurnFileChangeMap,
  input: {
    afterContent?: string;
    beforeContent: string | null;
    path: string;
    structuredPatch: DiffHunk[];
    toolName: string;
  },
): void {
  const fallback = countPatchLines(input.structuredPatch);
  const existing = changes.get(input.path);
  if (!existing) {
    changes.set(input.path, {
      afterContent: input.afterContent,
      beforeContent: input.beforeContent,
      fallbackAdditions: fallback.additions,
      fallbackDeletions: fallback.deletions,
      path: input.path,
      provenance: "builtin_file_tool",
      toolNames: new Set([input.toolName]),
      writeCount: 1,
    });
    return;
  }

  preparedStats.delete(existing);
  existing.afterContent = input.afterContent ?? existing.afterContent;
  if (existing.provenance === "git_turn_diff") {
    existing.beforeContent = input.beforeContent;
    existing.provenance = "builtin_file_tool";
  }
  existing.fallbackAdditions += fallback.additions;
  existing.fallbackDeletions += fallback.deletions;
  existing.toolNames.add(input.toolName);
  existing.writeCount += 1;
}

export function buildTurnFileChangeSummary(
  changes: RuntimeTurnFileChangeMap,
  options?: { targetMessageId?: string },
): TurnFileChangeSummary | undefined {
  if (changes.size === 0) return undefined;

  const items = Array.from(changes.values())
    .map((entry) => {
      const stat =
        entry.afterContent === undefined
          ? {
              additions: entry.fallbackAdditions,
              deletions: entry.fallbackDeletions,
            }
          : (preparedStats.get(entry) ??
            diffLineStat(
              entry.beforeContent ?? "",
              entry.afterContent,
              entry.path,
              DIFF_TIMEOUT_MS,
            ) ?? { additions: 0, deletions: 0 });
      const provenance = entry.provenance ?? "builtin_file_tool";
      return {
        additions: stat.additions,
        deletions: stat.deletions,
        path: entry.path,
        provenance,
        toolNames: Array.from(entry.toolNames).sort(),
        writeCount: entry.writeCount,
      };
    })
    .sort((left, right) => left.path.localeCompare(right.path));
  const rewindable = items.some((item) => item.provenance !== "git_turn_diff");

  return {
    additions: items.reduce((total, item) => total + item.additions, 0),
    deletions: items.reduce((total, item) => total + item.deletions, 0),
    files: items.length,
    items,
    rewindable,
    ...(options?.targetMessageId ? { targetMessageId: options.targetMessageId } : {}),
  };
}

function diffLineStat(
  beforeContent: string,
  afterContent: string,
  filePath: string,
  timeout: number,
): FileStat | undefined {
  const diff = structuredPatch(
    filePath,
    filePath,
    beforeContent,
    afterContent,
    undefined,
    undefined,
    {
      timeout,
    },
  );
  return diff ? countPatchLines(diff.hunks) : undefined;
}

function countPatchLines(hunks: DiffHunk[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;

  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      if (line.startsWith("-")) deletions += 1;
    }
  }

  return { additions, deletions };
}
