import assert from "node:assert/strict";
import test from "node:test";
import {
  retryAttemptLoopContinues,
  retryBudgetAllows,
  retryBudgetMaxAttempts,
} from "./retry-budget.js";

test("a finite child request budget can only narrow the provider's configured retries", () => {
  const budget = { maxAttempts: 3 };
  assert.equal(retryBudgetMaxAttempts(budget, 11), 3);
  assert.equal(retryBudgetMaxAttempts(budget, 2), 2);
  assert.equal(retryBudgetAllows(budget, 2, 11), true);
  assert.equal(retryBudgetAllows(budget, 3, 11), false);
  assert.equal(retryAttemptLoopContinues(budget, 3, 11), true);
  assert.equal(retryAttemptLoopContinues(budget, 4, 11), false);
});
