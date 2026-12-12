import assert from "node:assert/strict";
import test from "node:test";
import {
  parseSourceCheckoutChangedError,
  resolveSourceCheckoutError,
  sourceCheckoutErrorDetail,
} from "./sourceCheckoutError.js";

const changed = "Git checkout changed from main to feat/login. This session uses main.";
const legacyMissing = "Git checkout changed from main to no Git checkout. This session uses main.";

test("parses named branch checkout mismatch and enables switch-back", () => {
  assert.deepEqual(parseSourceCheckoutChangedError(changed), {
    expected: "main",
    current: "feat/login",
    canSwitchBack: true,
  });
});

test("parses detached HEAD and non-Git checkout mismatches without enabling branch switch-back", () => {
  assert.deepEqual(
    parseSourceCheckoutChangedError(
      "Git checkout changed from detached HEAD 0123456789ab to main. This session uses detached HEAD 0123456789ab.",
    ),
    {
      expected: "detached HEAD 0123456789ab",
      current: "main",
      canSwitchBack: false,
    },
  );
  assert.deepEqual(
    parseSourceCheckoutChangedError(
      "Git checkout changed from no Git checkout to main. This session uses no Git checkout.",
    ),
    {
      expected: "no Git checkout",
      current: "main",
      canSwitchBack: false,
    },
  );
});

test("ignores unrelated or inconsistent error messages", () => {
  assert.equal(parseSourceCheckoutChangedError("Git exited with code 128"), null);
  assert.equal(
    parseSourceCheckoutChangedError(
      "Git checkout changed from main to dev. This session uses other.",
    ),
    null,
  );
  assert.equal(parseSourceCheckoutChangedError(null), null);
});

test("stable checkout failures override misleading branch messages without offering recovery", () => {
  for (const [code, kind] of [
    ["SOURCE_CHECKOUT_MISSING", "missing"],
    ["SOURCE_CHECKOUT_UNAVAILABLE", "unavailable"],
  ] as const) {
    const error = { code, message: changed, underlyingErrorMessage: legacyMissing };
    assert.deepEqual(resolveSourceCheckoutError(error), { kind });
  }
});

test("a legacy missing destination is unverified, not a branch to switch back from or adopt", () => {
  assert.equal(parseSourceCheckoutChangedError(legacyMissing), null);
  for (const error of [
    { code: "UNKNOWN", message: legacyMissing },
    { code: "UNKNOWN", message: "Turn execution failed", underlyingErrorMessage: legacyMissing },
  ]) {
    assert.deepEqual(resolveSourceCheckoutError(error), { kind: "unavailable" });
  }
});

test("confirmed changes use verified names from current and legacy error payloads", () => {
  for (const error of [
    { code: "SOURCE_CHECKOUT_CHANGED", message: changed },
    { code: "UNKNOWN", message: "Turn execution failed", underlyingErrorMessage: changed },
  ]) {
    assert.deepEqual(resolveSourceCheckoutError(error), {
      kind: "changed",
      mismatch: { expected: "main", current: "feat/login", canSwitchBack: true },
    });
  }
  assert.equal(
    resolveSourceCheckoutError({ code: "UNKNOWN", message: "Git exited with code 128" }),
    null,
  );
});

test("switch-back requires an exact branch name even for a stable changed code", () => {
  assert.deepEqual(
    parseSourceCheckoutChangedError(
      "Git checkout changed from release/1.2 to main. This session uses release/1.2.",
    ),
    { expected: "release/1.2", current: "main", canSwitchBack: true },
  );
  assert.deepEqual(
    resolveSourceCheckoutError({
      code: "SOURCE_CHECKOUT_CHANGED",
      message: "Turn execution failed",
    }),
    { kind: "unavailable" },
  );
});

test("checkout diagnostics omit generic wrappers and repeated lines but keep distinct causes", () => {
  assert.equal(
    sourceCheckoutErrorDetail({
      code: "SOURCE_CHECKOUT_CHANGED",
      message: "Turn execution failed",
      underlyingErrorMessage: changed,
      detail: `Turn execution failed\r\n${changed}\r\nphase=checkout_execution_lease`,
      underlyingErrorDetail: "phase=checkout_execution_lease\nexit=128",
    }),
    `${changed}\nphase=checkout_execution_lease\nexit=128`,
  );
  assert.equal(
    sourceCheckoutErrorDetail({
      code: "SOURCE_CHECKOUT_UNAVAILABLE",
      message: "Turn execution failed",
      detail: "  Turn execution failed  ",
    }),
    undefined,
  );
});
