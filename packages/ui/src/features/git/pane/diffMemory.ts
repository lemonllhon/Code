import type { GitDiffResult } from "@lcode/shared";

export interface DiffEntry {
  revision: number;
  loading: boolean;
  diff: GitDiffResult | null;
}

export function trimGitPaneDiffs(
  entries: Record<string, DiffEntry>,
  pinned: string | null,
  maxEntries = 16,
  maxBytes = 4 * 1024 * 1024,
  searchMatch: string | null = null,
) {
  let next = entries;
  let count = 0;
  let bytes = 0;
  // 展开/在途受保护。其余按最近完成的读取保留，个别大文件不能挤掉所有小文件。
  for (const [key, entry] of Object.entries(entries).reverse()) {
    if (key === pinned || key === searchMatch || entry.loading) continue;
    const diff = entry.diff;
    const weight =
      2 *
      ((diff?.patch?.length ?? 0) +
        (diff?.beforeContent?.length ?? 0) +
        (diff?.afterContent?.length ?? 0));
    if (count < maxEntries && bytes + weight <= maxBytes) {
      count++;
      bytes += weight;
    } else {
      if (next === entries) next = { ...entries };
      delete next[key];
    }
  }
  return next;
}
