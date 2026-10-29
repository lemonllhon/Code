import assert from "node:assert/strict";
import test from "node:test";
import { ModelRetryBudget } from "@lcode/contracts";
import {
  retryAttemptLoopContinues,
  retryBudgetAllows,
  retryBudgetMaxAttempts,
} from "./retry-budget.js";
test("background budget makes one physical attempt; foreground and workflow policies stay unchanged", () => {
  assert.equal(retryAttemptLoopContinues(ModelRetryBudget.SingleAttempt, 1, 10), true);
  assert.equal(retryAttemptLoopContinues(ModelRetryBudget.SingleAttempt, 2, 10), false);
  assert.equal(retryBudgetAllows(ModelRetryBudget.SingleAttempt, 1, 10), false);
  assert.equal(retryBudgetMaxAttempts(ModelRetryBudget.SingleAttempt, 10), 1);
  assert.equal(retryBudgetAllows(ModelRetryBudget.Default, 1, 10), true);
  assert.equal(retryBudgetAllows(ModelRetryBudget.Unbounded, 10_000, 10), true);
});
