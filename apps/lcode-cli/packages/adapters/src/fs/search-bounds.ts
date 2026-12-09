export const SEARCH_TIMEOUT_MS = 25_000;
export const SEARCH_MAX_CONCURRENT = 4;
export const SEARCH_MAX_WAITING = 32;
export const SEARCH_STDOUT_BYTES = 4 * 1024 * 1024;
export const SEARCH_STDERR_BYTES = 64 * 1024;
export const SEARCH_MAX_CANDIDATES = 20_000;
export const SEARCH_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const SEARCH_MAX_LINE_COLUMNS = 500;
export type SearchIncompleteReason = "timeout" | "output_limit" | "candidate_limit";
export interface SearchProcessResult {
  code: number;
  stdout: string;
  stderr: string;
  incompleteReason?: SearchIncompleteReason;
}

/** 截断处不能把半条 JSON/路径当作完整记录。 */
export function completeSearchLines(buffer: Buffer): string {
  const newline = buffer.lastIndexOf(10);
  return newline < 0 ? "" : buffer.subarray(0, newline + 1).toString("utf8");
}

export function searchAbortError(): Error {
  return Object.assign(new Error("Search was cancelled"), { name: "AbortError" });
}
