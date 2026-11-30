import { EditErrorCode, type EditReplacement } from "@lcode/contracts";
import {
  findEditMatch,
  normalizeLineEndings,
  normalizeReplacementForMatch,
  preserveQuoteStyle,
} from "../edit-matchers.js";
import type { ToolHandlerFailure } from "../types.js";
import { findMatchLines } from "./edit-recovery-locator.js";

export interface BatchEditFailureItem {
  index: number;
  errorCode: number;
  message: string;
  matchLines?: readonly number[];
}

export type EditFailure = ToolHandlerFailure & {
  failedEditIndex?: number;
  stagedContent?: string;
  matchLines?: readonly number[];
  additionalFailures?: readonly BatchEditFailureItem[];
};
export function editFailure(
  errorCode: number,
  message: string,
  index?: number,
  total = 1,
): EditFailure {
  return {
    result: false,
    errorCode,
    message: total > 1 ? `Edit ${index! + 1} of ${total}: ${message}` : message,
    ...(total > 1 ? { failedEditIndex: index } : {}),
  };
}

interface EditPlan {
  result: true;
  newContent: string;
  actualOldString: string;
  actualNewString: string;
  matchStrategy?: string;
  matchCandidateCount?: number;
  matchAttempts: number;
}

/** Every replacement is staged before the original single CAS write; failures never publish a prefix. */
export function planEditReplacements(
  content: string,
  replacements: readonly EditReplacement[],
): EditPlan | EditFailure {
  let staged = content;
  let firstOld = "";
  let firstNew = "";
  let firstStrategy: string | undefined;
  let firstCandidates: number | undefined;
  let matchAttempts = 0;
  let primaryFailure: EditFailure | undefined;
  const additionalFailures: BatchEditFailureItem[] = [];

  for (const [index, replacement] of replacements.entries()) {
    const recordFailure = (
      code: number,
      message: string,
      matchLines?: readonly number[],
    ): EditFailure | undefined => {
      if (!primaryFailure) {
        primaryFailure = {
          ...editFailure(code, message, index, replacements.length),
          stagedContent: staged,
          ...(matchLines && matchLines.length > 0 ? { matchLines } : {}),
        };
        // 单项编辑失败立即返回；多项 batch 继续只读干跑剩余项，一次暴露全部问题。
        return replacements.length === 1 ? primaryFailure : undefined;
      }
      additionalFailures.push({
        index,
        errorCode: code,
        message: `Edit ${index + 1} of ${replacements.length}: ${message}`,
        ...(matchLines && matchLines.length > 0 ? { matchLines } : {}),
      });
      return undefined;
    };
    if (replacement.old_string === replacement.new_string) {
      const done = recordFailure(
        EditErrorCode.NO_CHANGE,
        "No changes to make: old_string and new_string are exactly the same.",
      );
      if (done) return done;
      continue;
    }
    const search = normalizeLineEndings(replacement.old_string);
    const requestedNew = normalizeLineEndings(replacement.new_string);
    let actualOld = "";
    let actualNew = requestedNew;
    if (replacement.old_string === "") {
      if (staged.trim() !== "") {
        const done = recordFailure(
          EditErrorCode.FILE_EXISTS_NO_OLD_STRING,
          "Cannot create new file - file already exists.",
        );
        if (done) return done;
        continue;
      }
      if (!primaryFailure) staged = requestedNew;
    } else {
      const match = findEditMatch({ content: staged, search, replaceAll: replacement.replace_all });
      matchAttempts++;
      if (match.status === "not_found") {
        const done = recordFailure(
          EditErrorCode.OLD_STRING_NOT_FOUND,
          "String to replace not found in file.",
        );
        if (done) return done;
        continue;
      }
      if (match.status === "ambiguous") {
        const lines = findMatchLines(staged, search);
        const done = recordFailure(
          EditErrorCode.AMBIGUOUS_REPLACE,
          ambiguousMessage(match.candidateCount, lines),
          lines,
        );
        if (done) return done;
        continue;
      }
      actualOld = match.actualString;
      const count = countOccurrences(staged, actualOld);
      if (!replacement.replace_all && count > 1) {
        const lines = findMatchLines(staged, actualOld);
        const done = recordFailure(
          EditErrorCode.AMBIGUOUS_REPLACE,
          ambiguousMessage(count, lines),
          lines,
        );
        if (done) return done;
        continue;
      }
      if (!primaryFailure) {
        actualNew = preserveQuoteStyle(
          search,
          actualOld,
          normalizeReplacementForMatch(match.strategy, requestedNew),
        );
        staged = applyReplacement(staged, actualOld, actualNew, replacement.replace_all);
        if (index === 0) {
          firstStrategy = match.strategy;
          firstCandidates = match.candidateCount;
        }
      }
    }
    if (!primaryFailure && index === 0) {
      firstOld = actualOld;
      firstNew = actualNew;
    }
  }
  if (primaryFailure) {
    return additionalFailures.length > 0
      ? { ...primaryFailure, additionalFailures }
      : primaryFailure;
  }
  return {
    result: true,
    newContent: staged,
    actualOldString: firstOld,
    actualNewString: firstNew,
    matchStrategy: firstStrategy,
    matchCandidateCount: firstCandidates,
    matchAttempts,
  };
}

function countOccurrences(content: string, needle: string): number {
  let count = 0,
    position = 0;
  while (position < content.length) {
    const index = content.indexOf(needle, position);
    if (index === -1) break;
    count++;
    position = index + needle.length;
  }
  return count;
}

function applyReplacement(
  content: string,
  oldString: string,
  newString: string,
  replaceAll: boolean,
): string {
  const search =
    newString === "" && !oldString.endsWith("\n") && content.includes(`${oldString}\n`)
      ? `${oldString}\n`
      : oldString;
  // 与旧 Edit 一致：回调返回 replacement，避免 $&/$$ 被 String.replace 解释。
  return replaceAll
    ? content.replaceAll(search, () => newString)
    : content.replace(search, () => newString);
}

function ambiguousMessage(count: number, lines?: readonly number[]): string {
  // 原始补丁已经在配对工具输入中；错误会进入生产日志，不再重复回显用户源码。
  const lineHint = lines && lines.length > 0 ? ` (lines ${lines.join(", ")})` : "";
  return count > 0
    ? `Found ${count} matches of the string to replace${lineHint}, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance.`
    : "old_string is not unique in the file. Provide more surrounding context or set replace_all to true.";
}
