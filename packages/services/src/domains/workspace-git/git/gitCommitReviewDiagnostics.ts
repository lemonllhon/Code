import { ZodError } from "zod";

const MAX_DIAGNOSTIC_ISSUES = 8;
const MAX_DIAGNOSTIC_PATH_DEPTH = 4;
const REVIEW_SCHEMA_KEYS = new Set([
  "decision",
  "warnings",
  "messages",
  "id",
  "message",
  "body",
  "mergedMessage",
]);

/** 不记录 issue.message、input 或 unrecognized_keys，未知键本身也可能包含隐私。 */
export function commitReviewFailureDiagnostic(error: unknown) {
  if (error instanceof ZodError)
    return {
      category: "schema",
      issueCount: error.issues.length,
      issues: error.issues.slice(0, MAX_DIAGNOSTIC_ISSUES).map((issue) => ({
        code: issue.code,
        path: issue.path
          .slice(0, MAX_DIAGNOSTIC_PATH_DEPTH)
          .map((part) =>
            typeof part === "number"
              ? part
              : typeof part === "string" && REVIEW_SCHEMA_KEYS.has(part)
                ? part
                : "[unknown]",
          ),
      })),
    };
  return { category: error instanceof SyntaxError ? "json" : "candidate_validation" };
}
