import assert from "node:assert/strict";
import test from "node:test";
import { browserFixture } from "./browser-control-broker.fixture.js";

for (const sessionId of ["root", "remote"]) {
  test(`${sessionId} worktree routes browser UI to origin and keeps execution file context`, async () => {
    const { port, sessions, requests } = browserFixture();
    const record = sessions.get(sessionId)!;
    record.workspace = {
      ...record.workspace,
      workspacePath: "/fixture/checkouts/task",
      originWorkspacePath: "/fixture/project",
      ...(sessionId === "remote" ? { originWorkspaceIdentity: " remote-origin " } : {}),
    };
    await port.list({ sessionId });
    await port.execute({
      sessionId,
      browserId: "iab-1",
      browserGeneration: 2,
      command: { method: "newTab" },
    });
    await port.closeSession?.({ sessionId });
    assert.equal(requests.length, 3);
    for (const request of requests) {
      assert.equal(
        request.workspaceKey,
        sessionId === "remote" ? "remote-origin" : "/fixture/project",
      );
      assert.equal(request.workspacePath, "/fixture/checkouts/task");
      assert.equal(request.workspaceIdentity, record.workspace.workspaceIdentity);
      assert.equal(request.remoteSessionId, record.workspace.remoteSessionId);
      assert.equal(request.clientMode, record.deliveryKind);
    }
  });
}

for (const field of [
  "workspacePath",
  "workspaceIdentity",
  "originWorkspaceIdentity",
  "originWorkspacePath",
  "remoteSessionId",
] as const) {
  test(`changing ${field} revokes a worktree browser lease`, async () => {
    const { port, sessions } = browserFixture();
    const record = sessions.get("remote")!;
    record.workspace.originWorkspacePath = "/fixture/project";
    await port.list({ sessionId: "remote" });
    record.workspace[field] = "changed-scope";
    await assert.rejects(port.list({ sessionId: "remote" }), /not active/);
  });
}

test("worktree cleanup retains its original owner and execution route after relocation", async () => {
  const { port, sessions, requests } = browserFixture();
  const record = sessions.get("remote")!;
  record.workspace.originWorkspacePath = "/fixture/project";
  record.workspace.originWorkspaceIdentity = "remote-origin";
  await port.execute({
    sessionId: "remote",
    browserId: "iab-1",
    browserGeneration: 2,
    command: { method: "newTab" },
  });
  record.workspace.workspacePath = "/fixture/new-checkout";
  record.workspace.originWorkspaceIdentity = "new-origin";
  await port.closeSession?.({ sessionId: "remote" });
  assert.equal(requests[1].workspaceKey, "remote-origin");
  assert.equal(requests[1].workspacePath, "C:/workspace");
  assert.equal(requests[1].workspaceIdentity, "remote-identity");
  assert.deepEqual(requests[1].command, { method: "closeSession" });
});
