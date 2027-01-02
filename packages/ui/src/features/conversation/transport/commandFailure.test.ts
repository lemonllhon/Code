import assert from "node:assert/strict";
import test from "node:test";
import { createCommandFailure, toSendSubmissionError } from "./commandFailure.js";
import { resolveSourceCheckoutError } from "../../git/branch-switcher/sourceCheckoutError.js";

test("command failures retain the server detail and reason without exposing an empty or duplicate message", () => {
  assert.equal(
    createCommandFailure(
      {
        reasonCode: "fault.command.executionFailed",
        message: "Method not found: executeProjectNative",
      },
      "Send failed",
    ).message,
    "fault.command.executionFailed: Method not found: executeProjectNative",
  );
  assert.equal(
    createCommandFailure({ reasonCode: "guard.rejected" }, "Send failed").message,
    "guard.rejected",
  );
  assert.equal(
    createCommandFailure({ reasonCode: "guard.rejected", message: "guard.rejected" }, "Send failed")
      .message,
    "guard.rejected",
  );
  assert.equal(
    createCommandFailure({ reasonCode: "  ", message: " " }, "Send failed").message,
    "Send failed",
  );
});

test("only typed checkout refusals for an existing session enable branch recovery", () => {
  const message =
    "Failed to resume persisted session s: Git checkout changed from release/1.2 to main. This session uses release/1.2. (fault.subscribe.resumeFailed)";
  const refusal = createCommandFailure(
    { reasonCode: "SOURCE_CHECKOUT_CHANGED", message },
    "Failed",
  );
  const error = toSendSubmissionError(refusal, "Failed", "s");
  assert.equal(error.taskId, "s");
  assert.deepEqual(resolveSourceCheckoutError(error), {
    kind: "changed",
    mismatch: { expected: "release/1.2", current: "main", canSwitchBack: true },
  });
  for (const other of [
    toSendSubmissionError(new Error(message), "Failed", "s"),
    toSendSubmissionError(
      createCommandFailure({ reasonCode: "fault.command.executionFailed", message }, "Failed"),
      "Failed",
      "s",
    ),
    toSendSubmissionError(refusal, "Failed", null),
  ]) {
    assert.equal(other.code, "SEND_FAILED");
    assert.equal(resolveSourceCheckoutError(other), null);
    assert.ok(other.detail?.includes(message));
  }
  for (const [reasonCode, kind] of [
    ["SOURCE_CHECKOUT_MISSING", "missing"],
    ["SOURCE_CHECKOUT_UNAVAILABLE", "unavailable"],
  ]) {
    const failure = createCommandFailure({ reasonCode, message }, "Failed");
    assert.deepEqual(resolveSourceCheckoutError(toSendSubmissionError(failure, "Failed", "s")), {
      kind,
    });
  }
});

test("send refusals preserve existing provider-not-ready behavior", () => {
  const message = "provider.notInRegistry";
  assert.deepEqual(toSendSubmissionError(new Error(message), "Failed", null), {
    code: "LCODE_RUNTIME_MODEL_UNAVAILABLE",
    message,
    detail: message,
  });
});

test("worktree binding refusals retain diagnostics without enabling source checkout actions", () => {
  const message = "Git checkout changed from task/example to main. This session uses task/example.";
  for (const kind of ["branch-changed", "missing", "ownership-changed", "unavailable"]) {
    const reasonCode = `guard.worktreeBinding.${kind}`;
    const failure = createCommandFailure({ reasonCode, message }, "Failed");
    const error = toSendSubmissionError(failure, "Failed", "s");
    assert.equal(error.code, reasonCode);
    assert.equal(error.taskId, "s");
    assert.equal(error.message, "Failed");
    assert.ok(error.detail?.includes(message));
    assert.equal(resolveSourceCheckoutError(error), null);
  }
  for (const failure of [
    new Error("guard.worktreeBinding.branch-changed"),
    createCommandFailure({ reasonCode: "guard.worktreeBinding.unknown", message }, "Failed"),
    createCommandFailure({ reasonCode: "guard.worktreeRecoveryRequired", message }, "Failed"),
  ]) {
    assert.equal(toSendSubmissionError(failure, "Failed", "s").code, "SEND_FAILED");
  }
});
