import { setImmediate as yieldTask } from "node:timers/promises";
import { outlineSource, prepareOutline } from "../../tool/handlers/outline-preparation.js";
import type { ReadFileStateEntry } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeTurnFileChangeEntry } from "../types.js";
import { prepareTurnFileStat } from "./turn-file-changes.js";

const FILE_LIMIT = 8;
const LINE_LIMIT = 128;
const TEXT_LIMIT = 16_384;
const LINE_LENGTH_LIMIT = 256;
const OUTLINE_SCAN_LIMIT = 512 * 1024;

function hasShellEdit(entry: RuntimeTurnFileChangeEntry) {
  return entry.toolNames.has("Bash") || entry.toolNames.has("BashBatch");
}

// 限制同步 diff 和符号提取的最坏输入，尤其避开压缩文件的单行正则和大量嵌套声明。
function smallText(text: string, outline = false) {
  if (text.length > TEXT_LIMIT) return false;
  const lines = text.split("\n", LINE_LIMIT + 1);
  // 对尚未闭合的声明，findBalancedEndLine 可能按每个声明重新扫描整个后缀。
  if (outline && lines.length * text.length > OUTLINE_SCAN_LIMIT) return false;
  return lines.length <= LINE_LIMIT && lines.every((line) => line.length <= LINE_LENGTH_LIMIT);
}

export async function prepareTurnWaitFiles(
  runtime: Pick<AgentRuntimeInternal, "currentTurnFileChanges" | "readFileState">,
  signal: AbortSignal,
  readPaths: readonly string[] = [],
): Promise<{ changedFiles?: number; additions?: number; deletions?: number; outlines?: number }> {
  const { currentTurnFileChanges: changes, readFileState: reads } = runtime;
  await yieldTask();
  const changedFiles = changes.size;
  const snapshots = new Map<
    string,
    { entry: RuntimeTurnFileChangeEntry; count: number; shell: boolean }
  >();
  const sources = new Map<string, ReadFileStateEntry>();
  const active = () => {
    if (
      signal.aborted ||
      runtime.currentTurnFileChanges !== changes ||
      runtime.readFileState !== reads ||
      changes.size !== changedFiles
    )
      return false;
    for (const [path, { entry, count, shell }] of snapshots) {
      if (
        changes.get(path) !== entry ||
        entry.writeCount !== count ||
        shell !== hasShellEdit(entry)
      )
        return false;
    }
    return true;
  };
  let additions = 0;
  let deletions = 0;
  let complete = changedFiles > 0 && changedFiles <= FILE_LIMIT;

  // 首次调度和每个文件之间归还事件循环，不允许后台准备把流、停止或重试挡在一批同步运算之后。
  for (const [path, entry] of changes) {
    if (!active()) return {};
    if (snapshots.size >= FILE_LIMIT) break;
    const shell = hasShellEdit(entry);
    snapshots.set(path, { entry, count: entry.writeCount, shell });
    // Git 影子差异按批累计，混合编辑也不会覆盖撤回用的内置快照。两者均不能作为当前净增删。
    const exactSource = entry.provenance === "git_turn_diff" ? entry.writeCount === 1 : !shell;
    const stat =
      exactSource && smallText(entry.beforeContent ?? "") && smallText(entry.afterContent ?? "")
        ? prepareTurnFileStat(entry)
        : undefined;
    if (stat) {
      additions += stat.additions;
      deletions += stat.deletions;
    } else {
      // 部分文件超出预算时不报总数，但继续预热其余小文件，避免把整批工作推迟到终态。
      complete = false;
    }
    await yieldTask();
  }

  let outlines = 0;
  const paths = new Set([...snapshots.keys(), ...readPaths.slice(0, FILE_LIMIT)]);
  for (const path of paths) {
    if (!active()) return {};
    if (sources.size >= FILE_LIMIT) break;
    const source = outlineSource(reads, path);
    if (!source || !smallText(source.content, true)) continue;
    const edit = changes.get(path);
    if (edit && (hasShellEdit(edit) || edit.afterContent !== source.content)) continue;
    sources.set(path, source);
    if (prepareOutline(source)) outlines++;
    await yieldTask();
  }
  if (!active()) return {};
  for (const [path, source] of sources) {
    if (outlineSource(reads, path) !== source) return {};
  }
  return {
    ...(changedFiles ? { changedFiles } : {}),
    ...(complete ? { additions, deletions } : {}),
    ...(outlines ? { outlines } : {}),
  };
}
