import assert from "node:assert/strict";
import test from "node:test";
import { toolNonExecutionReason } from "./tool-admission.js";

test("only a confirmed pre-dispatch refusal can be shown as not run", () => {
  const message =
    "Tool is not exposed in this request. Call ToolSearch first, then use the tool in the next model request.";
  assert.equal(
    toolNonExecutionReason({ code: "todo_review_required", message: "localized" }),
    "todoReview",
  );
  for (const code of ["tool_not_found", "fault.runtime.toolFailed"]) {
    assert.equal(toolNonExecutionReason({ code, message }), "unavailable");
    assert.equal(toolNonExecutionReason({ code, message: message + " failed" }), undefined);
    assert.equal(toolNonExecutionReason({ code, message: "Tool is not registered." }), undefined);
  }
  for (const code of ["tool_execution_failed", "permission_denied", "outcome_unknown"])
    assert.equal(toolNonExecutionReason({ code, message }), undefined);
  assert.equal(toolNonExecutionReason(undefined), undefined);
});
