import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDirectoryRuleSuggestions } from "./ruleSuggestions.js";
import { directoryCorrection } from "../domains/extensions/ruleSuggestions.js";
test("independent human corrections create one reviewable scoped suggestion only after opt-in", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rule-evidence-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createDirectoryRuleSuggestions(join(root, "library.json"));
  const scope = { directory: root, projectId: "A" };
  const note = (session: string, id: string) =>
    store.record(scope, "请改用工作区锁文件", session, id);
  await note("s0", "op0");
  await store.change(scope, { type: "enable", enabled: true });
  await note("s1", "op1");
  await note("s2", "op1");
  assert.deepEqual((await store.read(scope)).pending, []);
  await note("s2", "op2");
  const [item] = (await store.read(scope)).pending;
  assert.ok(item);
  assert.equal(item.count, 2);
  assert.deepEqual((await store.read({ ...scope, projectId: "AB" })).pending, []);
  await store.change(scope, { type: "dismiss", id: item.id });
  await note("s3", "op3");
  assert.deepEqual((await store.read(scope)).pending, []);
  for (const line of ["这次先跑单测", "纠正：例如使用 npm", "请改用密码 abc", "请改用这个？"])
    assert.equal(directoryCorrection(line), undefined);
});

test("removing or editing the source withdraws pending suggestions across its local scopes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rule-withdraw-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createDirectoryRuleSuggestions(join(root, "library.json"));
  const scope = { directory: root };
  const text = "Correction: use the file lock";
  await store.change(scope, { type: "enable", enabled: true });
  await store.record(scope, text, "one", "a");
  await store.record(scope, text, "two", "b");
  await store.withdraw(["two"], ["b"]);
  assert.equal((await store.read(scope)).pending.length, 0);
  await store.record(scope, text, "two", "c");
  assert.equal((await store.read(scope)).pending.length, 1);
  await store.withdraw(["one"]);
  assert.equal((await store.read(scope)).pending.length, 0);
});
