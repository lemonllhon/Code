import { releaseUnusedRemoteCredentials } from "@/features/remote-connection/hooks/remoteCredentialCleanup.js";
import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity, type RemoteWorkspaceSessionEntry } from "@lcode/shared";
import { buildRemoteWorkspaceSessionMutation } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { commitHistoryMutation, retainsWorkspace } from "./remoteWorkspaceHistoryCommit.js";

const target = { kind: "ssh" as const, host: "history.invalid", username: "fixture" };
function entry(workspacePath: string): RemoteWorkspaceSessionEntry {
  return {
    kind: "remote",
    workspacePath,
    workspaceIdentity: buildRemoteWorkspaceIdentity(workspacePath, target),
    target: { ...target, passwordCredentialKey: workspacePath },
    lastOpenedAt: 1,
    lastConnectionStatus: "failed",
  };
}
function fixture() {
  let sessions = [entry("/a"), entry("/b")];
  const events: string[] = [];
  const ports = {
    getRemoteSessions: () => sessions,
    getSettings: async () => ({ lastWorkspaceSession: sessions }),
    save: async (key: string) => {
      events.push("save:" + key);
    },
    remove: async (key: string) => {
      events.push("remove:" + key);
    },
    sync: async (next: RemoteWorkspaceSessionEntry[]) => {
      events.push("sync");
      sessions = next;
    },
    warn: () => {
      events.push("warn");
    },
  };
  const build = (workspacePath: string, password?: string) =>
    buildRemoteWorkspaceSessionMutation({
      remoteSessions: sessions,
      target: { ...target, password, cloudflareAccess: true },
      workspacePath,
      lastConnectionStatus: "connected",
      touchOpenedAt: true,
    });
  return {
    ports,
    build,
    events,
    replace(next: RemoteWorkspaceSessionEntry[]) {
      sessions = next;
    },
  };
}

test("sibling writes during an in-flight credential save survive the late commit", async () => {
  const { ports, build } = fixture();
  const a = build("/a", "fixture");
  const b = build("/b");
  const gate = Promise.withResolvers<void>();
  const pending = commitHistoryMutation(a, { ...ports, save: () => gate.promise });
  await commitHistoryMutation(b, ports);
  gate.resolve();
  await pending;
  assert.deepEqual(
    ports.getRemoteSessions().map((item) => item.lastConnectionStatus),
    ["connected", "connected"],
  );
  assert.ok(
    ports
      .getRemoteSessions()
      .every((item) => item.target.kind === "ssh" && item.target.cloudflareAccess),
  );
});

test("removed or replaced workspace and cancelled requests ignore late credential results", async () => {
  for (const action of ["remove", "replace", "cancel"]) {
    const { ports, build, events, replace } = fixture();
    let active = true;
    const pending = commitHistoryMutation(build("/a", "fixture"), ports, () => active);
    if (action === "cancel") active = false;
    else replace(action === "remove" ? [] : [entry("/a")]);
    await pending;
    assert.ok(!events.includes("sync"));
    assert.equal(
      ports.getRemoteSessions()[0]?.lastConnectionStatus,
      action === "remove" ? undefined : "failed",
    );
  }
});

test("release follows successful persistence and preserves existing settings and live references", async () => {
  const { ports, events, build } = fixture();
  const mutation = build("/a");
  await assert.rejects(
    commitHistoryMutation(mutation, {
      ...ports,
      sync: async () => {
        throw new Error("disk");
      },
    }),
    /disk/,
  );
  assert.deepEqual(events, []);
  await commitHistoryMutation(mutation, ports);
  assert.deepEqual(events, ["sync", "remove:/a"]);
  await releaseUnusedRemoteCredentials(["/b", "/saved", "/device", "/unused"], {
    ...ports,
    getSettings: async () => ({
      lastWorkspaceSession: [entry("/saved")],
      remoteDevices: {
        version: 1,
        devices: [
          {
            id: "id",
            name: "name",
            revision: 1,
            target: { ...target, passwordCredentialKey: "/device" },
          },
        ],
      },
    }),
  });
  assert.deepEqual(events, ["sync", "remove:/a", "remove:/unused"]);
});

test("a cleanup lookup failure cannot downgrade a committed workspace", async () => {
  const { ports, events, build } = fixture();
  await commitHistoryMutation(build("/a"), {
    ...ports,
    getSettings: async () => {
      throw new Error("unavailable");
    },
  });
  assert.deepEqual(events, ["sync", "warn"]);
});

test("changed credentials never overwrite a shared key, including cancellation and failed commits", async () => {
  for (const action of ["success", "cancel", "disk", "save", "late-ack"]) {
    const { ports, replace } = fixture();
    const previous = [entry("/a"), entry("/b")].map((item) => ({
      ...item,
      target: {
        ...target,
        passwordCredentialKey: "shared",
        privateKeyPassphraseCredentialKey: "shared-key",
      },
    }));
    replace(previous);
    const values = new Map([
      ["shared", "old password"],
      ["shared-key", "old passphrase"],
    ]);
    const mutation = buildRemoteWorkspaceSessionMutation({
      remoteSessions: ports.getRemoteSessions(),
      workspacePath: "/a",
      target: {
        ...target,
        password: "changed password",
        privateKeyPassphrase: "changed passphrase",
      },
      lastConnectionStatus: "connected",
      touchOpenedAt: true,
    });
    let active = true;
    let persisted = ports.getRemoteSessions();
    const result = commitHistoryMutation(
      mutation,
      {
        ...ports,
        save: async (key: string, value: string) => {
          values.set(key, value);
          if (action === "cancel") active = false;
          if (action === "save" && value === "changed passphrase") throw new Error("save");
        },
        remove: async (key) => {
          values.delete(key);
        },
        getSettings: async () => ({ lastWorkspaceSession: persisted }),
        sync: async (next) => {
          if (action === "disk") throw new Error("disk");
          persisted = next;
          if (action === "late-ack") throw new Error("late-ack");
          await ports.sync(next);
        },
      },
      () => active,
    );
    if (action === "success" || action === "cancel") await result;
    else await assert.rejects(result, new RegExp(action));
    assert.equal(values.get("shared"), "old password", action);
    assert.equal(values.get("shared-key"), "old passphrase", action);
    if (action === "success" || action === "late-ack") {
      const saved = persisted.find((item) => item.workspacePath === "/a")!.target;
      assert.equal(saved.kind, "ssh");
      assert.equal(values.get(saved.passwordCredentialKey!), "changed password");
      assert.equal(values.get(saved.privateKeyPassphraseCredentialKey!), "changed passphrase");
    } else {
      assert.equal(values.size, 2, action);
    }
  }
});

test("retention guard distinguishes equal paths on different endpoints and preserves canonical rebinding", () => {
  const source = entry("/a");
  const resolved = entry("/canonical");
  const other = {
    ...resolved,
    workspaceIdentity: buildRemoteWorkspaceIdentity("/canonical", {
      ...target,
      host: "other.invalid",
    }),
  };
  assert.equal(retainsWorkspace([other], source.workspaceIdentity!, resolved), false);
  assert.equal(
    retainsWorkspace([{ workspacePath: "/canonical" }], source.workspaceIdentity!, resolved),
    false,
  );
  assert.equal(retainsWorkspace([source], source.workspaceIdentity!, resolved), true);
  assert.equal(retainsWorkspace([resolved], source.workspaceIdentity!, resolved), true);
});
