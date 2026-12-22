import { OUTLINE_DEFAULT_MAX_SYMBOLS } from "@lcode/contracts";
import { createReadFileStateKey } from "../read-file-state.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "../types.js";
import { extractOutlineFromText, type ExtractedOutline } from "./outline-extractor.js";

// 快照替换、上下文压缩、工作区切换后不能按路径命中上一份大纲。缓存不写回已读凭据。
const PREPARATION_LIMIT = OUTLINE_DEFAULT_MAX_SYMBOLS + 1;
const outlines = new WeakMap<
  ReadFileStateEntry,
  { path: string; content: string; result: ExtractedOutline }
>();

function currentOutline(entry: ReadFileStateEntry) {
  const cached = outlines.get(entry);
  return cached?.path === entry.path && cached.content === entry.content
    ? cached.result
    : undefined;
}

export function outlineSource(state: ReadFileStateMap, path: string) {
  const entry = state.get(createReadFileStateKey(path, 1, undefined));
  if (
    !entry ||
    entry.path !== path ||
    entry.isPartialView ||
    entry.needsContentReplay ||
    entry.sourceTool === "Bash" ||
    entry.limit !== undefined ||
    (entry.offset ?? 1) !== 1
  )
    return undefined;
  return entry;
}

export function prepareOutline(entry: ReadFileStateEntry): boolean {
  let outline = currentOutline(entry);
  if (!outline) {
    outline = extractOutlineFromText(entry.content, entry.path, PREPARATION_LIMIT);
    outlines.set(entry, { path: entry.path, content: entry.content, result: outline });
  }
  return outline.symbols.length > 0;
}

// 必须先走工具自己的授权与实际文件读取。截断量会影响 Markdown / Python 的结束行，
// 不兼容的上限仍按原方法提取；返回副本避免结果消费者修改缓存。
export function readPreparedOutline(
  state: ReadFileStateMap | undefined,
  path: string,
  content: string,
  limit: number,
): ExtractedOutline | undefined {
  const entry = state && outlineSource(state, path);
  if (!entry || entry.content !== content) return undefined;
  const result = currentOutline(entry);
  if (
    !result ||
    result.symbols.length > limit ||
    (result.symbols.length === PREPARATION_LIMIT && limit > PREPARATION_LIMIT)
  )
    return undefined;
  return { ...result, symbols: result.symbols.map((symbol) => ({ ...symbol })) };
}
