import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSessionId, type ProjectId } from "@lcode/contracts";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import { lcodeProtocolMethods } from "@lcode/shared";
import { LCodeProtocolAgentServer } from "./server.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { WORKTREE_BINDING_ENTRY } from "./worktree-execution.js";
import { buildWorkspaceRef } from "./workspace.js";

test("cold workset recovery consumes the typed Host fault and returns only scoped history", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-workset-resume-"));
  const store = createSqliteSessionStore({ dbPath: join(dir, "fixture.sqlite") });
  const origin = buildWorkspaceRef({ workspacePath: dir });
  const checkout = join(dir, "checkout");
  const workspace = buildWorkspaceRef({ workspacePath: checkout });
  const sessionId = createSessionId();
  let runtimeCreates = 0;
  const server = new LCodeProtocolAgentServer({
    sessionStore: store,
    cwd: dir,
    createLCodeApp: async () => { runtimeCreates++; throw new Error("Recovery must not start a runtime"); },
  });
  t.after(async () => {
    await server.shutdown();
    store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await store.createSession({
    id: sessionId, projectID: "fixture-project" as ProjectId, slug: sessionId,
    directory: checkout, path: checkout, title: "Existing workset chat", version: "fixture",
  });
  await store.saveSessionEntry!({
    id: "worktree", sessionID: sessionId, type: WORKTREE_BINDING_ENTRY,
    time: { created: 1, updated: 1 },
    data: {
      ...workspace, originWorkspacePath: dir,
      executionSetRef: {
        executionSetId: "a".repeat(32), projectId: "fixture-project", origin: { workspacePath: dir },
        bindings: [{ repositoryId: "b".repeat(32), bindingId: "c".repeat(32), workspacePath: checkout }],
      },
    },
  });
  await store.saveMessage({ id: "saved-message", sessionID: sessionId, role: "user", time: { created: 1 } } as Parameters<typeof store.saveMessage>[0]);
  await store.savePart({ id: "saved-part", messageID: "saved-message", sessionID: sessionId, type: "text", text: "Keep the original history" } as Parameters<typeof store.savePart>[0]);

  const message = "The project member checkout is missing.";
  server.setNotificationSink((request) => {
    if (!("id" in request) || !("method" in request)) return;
    assert.equal(request.method, lcodeProtocolMethods.sessionRequestRuntimePreferences);
    void server.handleMessage({
      id: request.id, error: { code: -32603, message, data: { reasonCode: "guard.worktreeRecoveryRequired", message } },
    });
  });
  const { v4Gateway: gateway } = (server as unknown as { context: LCodeProtocolAgentServerContext }).context;
  const target = { topic: `conversation/${sessionId}`, clientMode: "desktop-continuous" as const };
  await assert.rejects(
    gateway!.subscribe({ ...target, connectionId: "foreign", workspace: buildWorkspaceRef({ workspacePath: join(dir, "foreign") }) }),
    /workspaceMismatch/,
  );
  const opened = await gateway!.subscribe({ ...target, connectionId: "owner", workspace: origin });
  assert.equal(opened.initialFrame?.payload.kind, "snapshot");
  assert.equal(opened.initialFrame.payload.snapshot.worktreeRecoveryRequired, message);
  assert.match(JSON.stringify(opened.initialFrame), /Keep the original history/);
  assert.equal(runtimeCreates, 0);
});
