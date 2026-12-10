import type { LCodeTaskChangeSummary, LCodeTaskMeta } from "@lcode/shared";
import { getPathLeaf } from "@/shared/lib/path.js";

interface TaskChangeSummaryIntl {
  formatMessage: (desc: { id: string }, values?: Record<string, string>) => string;
}

function trimTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

export function getTaskChangeSummary(
  task: Pick<LCodeTaskMeta, "changeSummary"> | null | undefined,
): LCodeTaskChangeSummary | null {
  if (!task?.changeSummary || task.changeSummary.files.length === 0) {
    return null;
  }

  return task.changeSummary;
}

function formatTaskChangeStats(
  summary: LCodeTaskChangeSummary,
  intl: TaskChangeSummaryIntl,
): string {
  return intl.formatMessage(
    { id: "taskList.changeStats" },
    {
      added: String(summary.added),
      removed: String(summary.removed),
    },
  );
}

export function formatTaskTitleWithChanges(
  title: string,
  summary: LCodeTaskChangeSummary | null,
  intl: TaskChangeSummaryIntl,
): string {
  if (!summary) {
    return title;
  }

  return `${title} (${formatTaskChangeStats(summary, intl)})`;
}

export function toWorkspaceRelativePath(workspacePath: string, filePath: string): string {
  const normalizedWorkspacePath = trimTrailingSeparators(workspacePath.replace(/\\/g, "/"));
  const normalizedFilePath = filePath.replace(/\\/g, "/");

  if (normalizedFilePath === normalizedWorkspacePath) {
    return getPathLeaf(filePath);
  }

  const exactPrefix = `${normalizedWorkspacePath}/`;
  if (normalizedFilePath.startsWith(exactPrefix)) {
    return normalizedFilePath.slice(exactPrefix.length) || getPathLeaf(filePath);
  }

  // Windows 路径在不同来源下大小写可能不一致，这里做一次只用于比较的降级匹配。
  const caseInsensitivePrefix = exactPrefix.toLowerCase();
  if (normalizedFilePath.toLowerCase().startsWith(caseInsensitivePrefix)) {
    return normalizedFilePath.slice(exactPrefix.length) || getPathLeaf(filePath);
  }

  return normalizedFilePath;
}
