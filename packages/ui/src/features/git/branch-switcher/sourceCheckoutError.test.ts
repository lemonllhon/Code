import assert from "node:assert/strict";
import test from "node:test";
import { parseSourceCheckoutChangedError } from "./sourceCheckoutError.js";

test("parses named branch checkout mismatch and enables switch-back", () => {
  assert.deepEqual(
    parseSourceCheckoutChangedError(
      "Git checkout changed from main to feat/login. This session uses main.",
    ),
    {
      expected: "main",
      current: "feat/login",
      canSwitchBack: true,
    },
  );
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
