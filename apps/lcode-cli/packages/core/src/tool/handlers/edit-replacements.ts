import { EditErrorCode, type EditReplacement } from "@lcode/contracts";
import {
  findEditMatch,
  normalizeLineEndings,
  normalizeReplacementForMatch,
  preserveQuoteStyle,
} from "../edit-matchers.js";
import type { ToolHandlerFailure } from "../types.js";

type EditFailure = ToolHandlerFailure & { failedEditIndex?: number };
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
  for (const [index, replacement] of replacements.entries()) {
    const fail = (code: number, message: string) =>
      editFailure(code, message, index, replacements.length);
    if (replacement.old_string === replacement.new_string)
      return fail(
        EditErrorCode.NO_CHANGE,
        "No changes to make: old_string and new_string are exactly the same.",
      );
    const search = normalizeLineEndings(replacement.old_string);
    const requestedNew = normalizeLineEndings(replacement.new_string);
    let actualOld = "";
    let actualNew = requestedNew;
    if (replacement.old_string === "") {
      if (staged.trim() !== "")
        return fail(
          EditErrorCode.FILE_EXISTS_NO_OLD_STRING,
          "Cannot create new file - file already exists.",
        );
      staged = requestedNew;
    } else {
      const match = findEditMatch({ content: staged, search, replaceAll: replacement.replace_all });
      matchAttempts++;
      if (match.status === "not_found")
        return fail(
          EditErrorCode.OLD_STRING_NOT_FOUND,
          `String to replace not found in file.\nString: ${replacement.old_string}`,
        );
      if (match.status === "ambiguous")
        return fail(
          EditErrorCode.AMBIGUOUS_REPLACE,
          ambiguousMessage(match.candidateCount, replacement.old_string),
        );
      actualOld = match.actualString;
      const count = countOccurrences(staged, actualOld);
      if (!replacement.replace_all && count > 1)
        return fail(
          EditErrorCode.AMBIGUOUS_REPLACE,
          ambiguousMessage(count, replacement.old_string),
        );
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
    if (index === 0) {
      firstOld = actualOld;
      firstNew = actualNew;
    }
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

function ambiguousMessage(count: number, oldString: string): string {
  return count > 0
    ? `Found ${count} matches of the string to replace, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance.\nString: ${oldString}`
    : "old_string is not unique in the file. Provide more surrounding context or set replace_all to true.";
}
