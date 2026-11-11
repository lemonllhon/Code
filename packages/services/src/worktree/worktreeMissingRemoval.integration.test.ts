import assert from "node:assert/strict";
import test from "node:test";
import { rm, access } from "node:fs/promises";
import { fixture } from "./testFixture.js";
import { createWorktreeService } from "./node.js";

test("missing checkout is permanently deleted after restart with its owned branch", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "owner",
    requestId: "missing",
  });
  const sibling = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "sibling",
    requestId: "sibling",
  });
  await rm(binding.checkoutPath, { recursive: true, force: true });
  const purged: string[] = [];
  const service = createWorktreeService({
    ...f.options,
    collectDiscardSessions: async (value) => {
      assert.equal(value.id, binding.id);
      return ["owner", "fork"];
    },
    discardSessions: async (value, ids) => {
      assert.equal(value.id, binding.id);
      purged.push(...ids);
    },
  });
  assert.equal(
    (await service.list({ workspacePath: f.repo })).find((value) => value.id === binding.id)?.health
      ?.kind,
    "missing",
  );
  const request = {
    bindingId: binding.id,
    requestId: "delete-missing",
    discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
  };
  const result = await service.archive(request);
  assert.equal(result.status, "deleted");
  assert.equal(await f.command(f.repo, "branch", "--list", binding.branch), "");
  assert.deepEqual(purged, ["owner", "fork"]);
  await access(sibling.checkoutPath);
  assert.notEqual(await f.command(f.repo, "branch", "--list", sibling.branch), "");
  assert.equal((await service.archive(request)).status, "deleted");
  assert.deepEqual(purged, ["owner", "fork"]);
});
test("name language inherits Host defaults without freezing project overrides", async (t) => {
  const f = await fixture(t);
  const scope = { workspacePath: f.repo };
  assert.equal((await f.service.getManagementSettings()).nameLanguage, "zh");
  await f.service.updateManagementSettings({ retainedCount: 3 }, scope);
  await f.service.updateManagementSettings({ nameLanguage: "en" });
  assert.equal((await f.service.getManagementSettings(scope)).nameLanguage, "en");
  await f.service.updateManagementSettings({ nameLanguage: "zh" }, scope);
  assert.equal(
    (await createWorktreeService(f.options).getManagementSettings(scope)).nameLanguage,
    "zh",
  );
  const remote = { ...scope, workspaceIdentity: "fixture-attachment-a" };
  await f.service.updateManagementSettings({ nameLanguage: "zh" }, remote);
  assert.equal(
    (await f.service.getManagementSettings({ ...scope, workspaceIdentity: "fixture-attachment-b" }))
      .nameLanguage,
    "en",
  );
  await assert.rejects(f.service.updateManagementSettings({ nameLanguage: "invalid" as "zh" }));
});
