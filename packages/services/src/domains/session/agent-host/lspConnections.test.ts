import assert from "node:assert/strict";
import test from "node:test";
import { createLspConnections } from "./lspConnections.js";

test("live LSP roots follow the last local owner, track active servers and ignore stale or remote reports", () => {
  let reloads = 0;
  const owner = createLspConnections(() => reloads++);
  const first = {},
    second = {};
  const local = { root: "/repo", serverId: "typescript" };
  const rust = { root: "/repo", serverId: "rust-analyzer" };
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
  assert.deepEqual(owner.serversByRoot().get("/repo"), ["typescript"]);
  owner.accept(second, { sequence: 2, connections: [rust] });
  assert.deepEqual(owner.serversByRoot().get("/repo"), ["rust-analyzer", "typescript"]);
  owner.remove(first);
  assert.deepEqual(owner.roots(), ["/repo"]);
  assert.deepEqual(owner.serversByRoot().get("/repo"), ["rust-analyzer"]);
  owner.accept(second, { sequence: 3, connections: [] });
  assert.deepEqual(owner.roots(), []);
  assert.equal(owner.serversByRoot().size, 0);
  owner.accept(second, { sequence: 4, connections: [local] });
  owner.remove(second);
  assert.deepEqual(owner.roots(), []);
  owner.notifyConfigChanged();
  assert.equal(reloads, 1);
  assert.ok(changes >= 5);
  owner.dispose();
});
