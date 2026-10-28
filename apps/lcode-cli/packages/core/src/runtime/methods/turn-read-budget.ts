import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import { collectContextSourceStatistics } from "../../context/source-statistics.js";
import { READ_CONTEXT_REVIEW_CHARACTERS } from "../../context/read-budget.js";

const REVIEW_NOTICE =
  "Reading review: substantial file context is already present. Reuse current evidence, identify the remaining question and proceed to required specs/tests/implementation when sufficient. Batch known independent ranges; do not shrink coherent reads into tiny pages that add model round trips. Explicit full-read and verification requirements still apply.";

/** 原 turn 请求投影派生数字；不持久化提示，不修改召回或 accepted history。 */
export function prepareReadBudget(entries: readonly RuntimeMessageEntry[], noticeIssued = false) {
  const { read_output } = collectContextSourceStatistics([], entries).sourceCharacters;
  const notice =
    !noticeIssued && read_output >= READ_CONTEXT_REVIEW_CHARACTERS ? REVIEW_NOTICE : undefined;
  return {
    budget: { readCharacters: read_output },
    notice,
    noticeIssued: noticeIssued || Boolean(notice),
  };
}
