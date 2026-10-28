import {
  createCoreError,
  CoreErrorType,
  type FileSystemReadTextRangeResult,
  type ReadSelection,
} from "@lcode/contracts";
import type { ReadFileStateEntry } from "../types.js";
import { READ_CONTEXT_REVIEW_CHARACTERS } from "../../context/read-budget.js";

const CONTEXT_CHARACTERS = 24_000;
const FOLLOWUP_CHARACTERS = CONTEXT_CHARACTERS * 2;
export const READ_CONTEXT_BEFORE_LINES = 40;
const NEARBY_LINES = 80;
const FULL_FILE_TOLERANCE = 1.5;
// 已累积较多上下文时，不能再机械缩页增加补读往返；接近完整的文件优先一次容纳。
const HIGH_CONTEXT_TOLERANCE = 2;

/** 从同一次端口读取中选取连贯范围，避免小页先返回后再增加模型往返。 */
export function selectAdaptiveRead(input: {
  read: FileSystemReadTextRangeResult;
  mode?: "auto" | "full";
  focusLine?: number;
  previous?: ReadFileStateEntry;
  readCharacters?: number;
}): { read: FileSystemReadTextRangeResult; selection: ReadSelection } {
  const { read, previous, focusLine } = input;
  if (focusLine !== undefined && focusLine > read.totalLines) {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      `focus_line ${focusLine} exceeds the file's ${read.totalLines} lines. Use a verified search location.`,
      { recoverable: true, context: { code: "read_focus_out_of_range" } },
    );
  }
  const lines = read.content.length ? read.content.split("\n") : [];
  const focusIndex = focusLine === undefined ? 0 : Math.max(0, focusLine - read.startLine);
  const sameVersion = Boolean(previous?.revisionId && previous.revisionId === read.revision?.id);
  const previousEnd = (previous?.offset ?? 1) + (previous?.limit ?? 0);
  const adjacent =
    focusLine !== undefined &&
    sameVersion &&
    previous?.limit !== undefined &&
    focusLine >= (previous.offset ?? 1) &&
    Math.abs(focusLine - previousEnd) <= NEARBY_LINES;
  const target = adjacent ? FOLLOWUP_CHARACTERS : CONTEXT_CHARACTERS;
  const tolerance =
    (input.readCharacters ?? 0) >= READ_CONTEXT_REVIEW_CHARACTERS
      ? HIGH_CONTEXT_TOLERANCE
      : FULL_FILE_TOLERANCE;
  let start = 0;
  let end = lines.length;
  let reason: ReadSelection["reason"] = input.mode === "full" ? "explicit_full" : "complete_file";
  if (input.mode !== "full" && read.content.length > target * tolerance) {
    start = focusIndex;
    let leadingCharacters = 0;
    // 目标前的超长行不能先吃完整个预算，导致已知目标仍需下一轮补读。
    while (
      start > 0 &&
      focusIndex - start < READ_CONTEXT_BEFORE_LINES &&
      leadingCharacters + lines[start - 1]!.length + 1 <= target / 4
    ) {
      leadingCharacters += lines[start - 1]!.length + 1;
      start--;
    }
    end = start;
    let chars = 0;
    while (end < lines.length && (chars < target || end <= focusIndex)) {
      chars += lines[end]!.length + 1;
      end++;
    }
    // 空行只作为可解释的文本边界，不假装能推断完整函数/AST。
    let extra = 0;
    for (let i = end; i < lines.length && extra < target / 4; i++) {
      extra += lines[i]!.length + 1;
      if (!lines[i]!.trim()) {
        end = i + 1;
        break;
      }
    }
    reason = adjacent
      ? "adjacent_followup"
      : focusLine === undefined
        ? "unfocused_prefix"
        : "focused_context";
  }
  const selected = lines.slice(start, end);
  const startLine = read.startLine + start;
  const endLine = selected.length ? startLine + selected.length - 1 : startLine - 1;
  const reachedEOF = endLine >= read.totalLines || read.totalLines === 0;
  return {
    read: { ...read, content: selected.join("\n"), startLine, lineCount: selected.length },
    selection: {
      mode: input.mode ?? "auto",
      reason,
      endLine,
      reachedEOF,
      ...(!reachedEOF ? { nextOffset: endLine + 1 } : {}),
      ioReadCount: 1,
    },
  };
}
