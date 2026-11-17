import assert from "node:assert/strict";
import { access, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { executionSetFixture } from "./adapters/testFixture.js";
import { createExecutionSetStore } from "./adapters/store.js";
import { createProjectExecutionSetService } from "./node.js";

test("four chats share one plan; deletion exposes progress and resumes after retired source Git disappears", async (t) => {
  const f = await executionSetFixture(t);
  const origin = { workspacePath: f.repositories[0]! };
  const chats = ["first", "second", "third", "fourth"];
  let partialReceipt = true,
    interrupt = true;
  const deleted: string[] = [],
    discarded: string[] = [];
  const options = {
    dataDir: join(f.root, "sets"),
    worktrees: {
      ...f.worktrees,
      archive: async (input: Parameters<typeof f.worktrees.archive>[0]) => {
        discarded.push(input.bindingId);
        if (interrupt && discarded.length === 2)
          throw new Error("interrupted before retired member");
        return f.worktrees.archive(input);
      },
    },
    stopSessions: async () => ({
      stopped: true as const,
      sessionIds: partialReceipt ? chats.slice(0, 3) : chats,
    }),
    deleteSessions: async (snapshot: { sessions: { sessionId: string }[] }) => {
      deleted.push(...snapshot.sessions.map((s) => s.sessionId));
    },
  };
  const owner = createProjectExecutionSetService(options);
  const snapshot = await owner.prepare({
    operationId: "prepare",
    name: "Shared fixture",
    projectContext: projectContextForDefinition(
      {
        id: "suite",
        name: "Suite",
        primaryFolderPath: origin.workspacePath,
        sourceFolderPaths: f.repositories,
      },
      origin,
    ),
  });
  const target = { ...origin, executionSetId: snapshot.id };
  for (const sessionId of chats)
    await owner.attachSession({ ...target, sessionId, operationId: `attach-${sessionId}` });
  const views = await owner.bindings(target);
  assert.equal(views.length, 2);
  const latest = (await owner.get(target))!;
  const request = { ...target, expectedRevision: latest.revision, operationId: "delete" };
  await assert.rejects(owner.delete!(request), /not all stopped/);
  assert.deepEqual(discarded, []);
  partialReceipt = false;
  await assert.rejects(owner.delete!(request), /interrupted before retired member/);
  assert.equal((await owner.bindings(target))[0]!.binding!.status, "deleted");
  const store = createExecutionSetStore(options.dataDir);
  const record = (await store.read(snapshot.id))!;
  await store.write({ ...record, activeMemberIds: [record.projectContext.members[0]!.memberId] });
  await rm(views[1]!.binding!.checkoutPath, { recursive: true, force: true });
  await rm(join(f.repositories[1]!, ".git"), { recursive: true, force: true });
  assert.equal(
    (await owner.bindings(target)).length,
    2,
    "deletion progress retains retired members without reading Git",
  );
  interrupt = false;
  await createProjectExecutionSetService(options).delete!(request);
  assert.equal(await owner.get(target), null);
  assert.deepEqual(deleted, chats);
  assert.equal(discarded.filter((id) => id === views[0]!.binding!.id).length, 1);
  await access(join(f.repositories[0]!, "index.txt"));
  await access(join(f.repositories[1]!, "index.txt"));
});
