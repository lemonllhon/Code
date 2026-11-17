import assert from "node:assert/strict";
import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createWorktreeService, createCheckoutCoordinator } from "./node.js";
import { fixture } from "./testFixture.js";

for (const removeSource of [false, true])
  test(`discard reconciles absent Git and checkout with source ${removeSource ? "removed" : "preserved"}`, async (t) => {
    const f = await fixture(t);
    if (removeSource) await f.service.updateManagementSettings({ rootLocation: "project" });
    const binding = await f.service.prepare({
      workspacePath: f.repo,
      taskId: "one",
      requestId: "one",
    });
    await rm(binding.checkoutPath, { recursive: true, force: true });
    await rm(removeSource ? f.repo : join(f.repo, ".git"), { recursive: true, force: true });
    const calls: string[] = [];
    const service = createWorktreeService({
      ...f.options,
      stopWorktreeExecution: async () => {
        calls.push("stop");
      },
      collectDiscardSessions: async () => ["one", "two"],
      discardSessions: async (value, ids, writer) => {
        assert.equal(value.id, binding.id);
        assert.equal(writer.workspacePath, binding.checkoutPath);
        assert.deepEqual(ids, ["one", "two"]);
        calls.push("purge");
      },
    });
    const request = {
      bindingId: binding.id,
      requestId: "delete",
      discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
    };
    assert.equal((await service.archive(request)).status, "deleted");
    assert.deepEqual(calls, ["stop", "purge"]);
    assert.equal((await createWorktreeService(f.options).archive(request)).status, "deleted");
    if (!removeSource) await access(join(f.repo, "file.txt"));
    else await assert.rejects(access(f.repo));
  });

test("missing Git never authorizes deleting remaining or reappearing resource files", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "one",
    requestId: "one",
  });
  await rm(join(f.repo, ".git"), { recursive: true, force: true });
  const request = {
    bindingId: binding.id,
    requestId: "delete",
    discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
  };
  await assert.rejects(f.service.archive(request), /remaining|reappeared/i);
  await access(join(binding.checkoutPath, "file.txt"));
  await rm(binding.checkoutPath, { recursive: true, force: true });
  let fault = true;
  const options = {
    ...f.options,
    fault: async (point: string) => {
      if (point === "discard.after-sessions" && fault)
        throw new Error("injected cleanup interruption");
    },
  };
  await assert.rejects(
    createWorktreeService(options).archive(request),
    /injected cleanup interruption/,
  );
  await f.command(f.repo, "init", "--initial-branch=main");
  fault = false;
  await assert.rejects(createWorktreeService(options).archive(request), /reappeared/i);
  await access(join(f.repo, ".git"));
  await access(join(f.repo, "file.txt"));
});

test("missing repository cleanup retains its journal when a session cannot stop", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "one",
    requestId: "one",
  });
  await rm(binding.checkoutPath, { recursive: true, force: true });
  await rm(join(f.repo, ".git"), { recursive: true, force: true });
  let blocked = true;
  let purges = 0;
  const options = {
    ...f.options,
    stopWorktreeExecution: async () => {
      if (blocked) throw new Error("session still running");
    },
    collectDiscardSessions: async () => ["one", "two"],
    discardSessions: async () => {
      purges++;
    },
  };
  const request = {
    bindingId: binding.id,
    requestId: "delete",
    discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
  };
  await assert.rejects(createWorktreeService(options).archive(request), /session still running/);
  assert.equal(purges, 0);
  blocked = false;
  assert.equal((await createWorktreeService(options).archive(request)).status, "deleted");
  assert.equal(purges, 1);
  await writeFile(join(f.repo, "preserved.txt"), "original source remains");
});

test("missing repository writer keeps common-directory exclusivity without invoking Git", async (t) => {
  const f = await fixture(t);
  const one = await f.service.prepare({ workspacePath: f.repo, taskId: "one", requestId: "one" });
  const two = await f.service.prepare({ workspacePath: f.repo, taskId: "two", requestId: "two" });
  await rm(one.checkoutPath, { recursive: true, force: true });
  await rm(two.checkoutPath, { recursive: true, force: true });
  await rm(join(f.repo, ".git"), { recursive: true, force: true });
  const coordinator = createCheckoutCoordinator({
    ...f.options,
    git: {
      run: async () => {
        throw new Error("must not invoke Git for removed repository");
      },
    },
  });
  const request = {
    workspacePath: one.checkoutPath,
    ownerId: "delete-one",
    resource: "repository-checkout" as const,
    missingRepository: { commonDirectory: one.commonDirectory },
    waitMs: 0,
  };
  const lease = await coordinator.acquire(request);
  await assert.rejects(
    coordinator.acquire({ ...request, workspacePath: two.checkoutPath, ownerId: "delete-two" }),
    /busy/i,
  );
  await coordinator.release(lease);
  const second = await coordinator.acquire({
    ...request,
    workspacePath: two.checkoutPath,
    ownerId: "delete-two",
  });
  await coordinator.release(second);
});

test("existing Git metadata with an unreadable HEAD is preserved rather than treated as a removed repository", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "one",
    requestId: "one",
  });
  await rm(binding.checkoutPath, { recursive: true, force: true });
  await rm(join(f.repo, ".git", "HEAD"));
  let purges = 0;
  const service = createWorktreeService({
    ...f.options,
    collectDiscardSessions: async () => ["one"],
    discardSessions: async () => {
      purges++;
    },
  });
  await assert.rejects(
    service.archive({
      bindingId: binding.id,
      requestId: "delete",
      discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
    }),
  );
  assert.equal(purges, 0);
  await access(join(f.repo, ".git"));
  await access(join(f.repo, "file.txt"));
});
