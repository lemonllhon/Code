import assert from "node:assert/strict";
import test from "node:test";
import { RoutingRecovery } from "../src/routing/recovery.js";

test("authoritative recovery bumps the owner version so delayed failures cannot restore old cooling", () => {
  const owner = new RoutingRecovery();
  const first = owner.reserve(["account"], "first", 0);
  const delayed = owner.reserve(["account"], "delayed", 0);
  owner.dispatch(first, 0);
  owner.dispatch(delayed, 0);
  owner.fail(first, ["account"], 10000, "quota:1");
  assert.equal(owner.recoveryHint("account"), "quota:1");
  assert.equal(owner.recover("account", "wrong-proof"), false);
  assert.equal(owner.recover("account", "quota:1"), true);
  owner.fail(delayed, ["account"], 20000, "quota:1");
  assert.equal(owner.available(["account"], 1), true);
  owner.finish(first, "failed", 1);
  owner.finish(delayed, "failed", 1);
  assert.equal(owner.count(), 0);
});

test("mixed failure causes invalidate early recovery proof", () => {
  const owner = new RoutingRecovery();
  const credit = owner.reserve(["account"], "credit", 0);
  const other = owner.reserve(["account"], "other", 0);
  owner.fail(credit, ["account"], 100, "credit:1");
  owner.fail(other, ["account"], 200);
  assert.equal(owner.recoveryHint("account"), undefined);
  assert.equal(owner.recover("account", "credit:1"), false);
  assert.equal(owner.available(["account"], 1), false);
});
