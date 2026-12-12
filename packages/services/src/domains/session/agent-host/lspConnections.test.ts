import assert from "node:assert/strict";
import test from "node:test";
import { createLspConnections } from "./lspConnections.js";

test("live LSP roots follow the last local owner and ignore stale or remote reports", () => {
  const owner = createLspConnections();
  const first = {},
    second = {};
  const local = { root: "/repo", serverId: "typescript" };
  const connected = { sequence: 2, connections: [local] };
  let changes = 0;
  owner.onDidChange(() => changes++);
  owner.accept(first, {
    sequence: 1,
    connections: [
      { ...local, workspaceIdentity: "remote" },
      { ...local, remoteSessionId: "remote" },
    ],
  });
  assert.deepEqual(owner.roots(), []);
  owner.accept(first, connected);
  owner.accept(first, { sequence: 1, connections: [] });
  assert.deepEqual(owner.roots(), ["/repo"]);
  owner.accept(second, connected);
  owner.remove(first);
  assert.deepEqual(owner.roots(), ["/repo"]);
  owner.accept(second, { sequence: 3, connections: [] });
  assert.deepEqual(owner.roots(), []);
  owner.accept(second, { sequence: 4, connections: [local] });
  owner.remove(second);
  assert.deepEqual(owner.roots(), []);
  assert.ok(changes >= 4);
  owner.dispose();
});
