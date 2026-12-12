import assert from "node:assert/strict";
import test from "node:test";
import { readSourceCheckout } from "./source-checkout-probe.js";

test("a pinned checkout retries only inconclusive reads, not a different valid ref", async () => {
  for (const result of ["first", "second"]) {
    const attempts: string[] = [];
    const checkout = await readSourceCheckout("fixture", new AbortController().signal, {
      required: true,
      run: async (stage) => {
        attempts.push(stage);
        if (attempts.length === 1) return "false";
        return stage === "worktree" ? "true" : `refs/heads/${result}`;
      },
    });
    assert.deepEqual(checkout, { kind: "branch", value: `refs/heads/${result}` });
    assert.deepEqual(attempts, ["worktree", "worktree", "branch"]);
  }
});

test("timeouts and invalid output are bounded, classified and redacted", async () => {
  const diagnostics: unknown[] = [];
  await assert.rejects(
    readSourceCheckout("fixture", new AbortController().signal, {
      required: false,
      report: (failure) => diagnostics.push(failure),
      run: async (stage) => {
        if (stage === "worktree") return "true";
        if (diagnostics.length === 0)
          throw Object.assign(new Error("private"), { killed: true, stderr: "private" });
        return "private";
      },
    }),
    { code: "SOURCE_CHECKOUT_UNAVAILABLE" },
  );
  assert.equal(diagnostics.length, 3);
  assert.match(JSON.stringify(diagnostics), /timeout.*invalid_output/);
  assert.doesNotMatch(JSON.stringify(diagnostics), /private/);
});

test("cancellation during retry never starts another process", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    readSourceCheckout("fixture", controller.signal, {
      required: true,
      report: () => queueMicrotask(() => controller.abort()),
      run: async () => {
        calls++;
        return "false";
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});
