import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  buildRemoteWorkspaceSessionMutation,
  getRemoteWorkspaceSessionEntries,
  removeRemoteWorkspaceSessionEntries,
} from "./remoteWorkspaceHistory.js";
import {
  reconnectRemoteWorkspaceHistoryEntry,
  type SshReconnectCredentials,
} from "@/features/app-shell/bootstrap/reconnectRemoteWorkspaceHistoryEntry.js";

const fixture = { kind: "ssh" as const, host: "history.invalid", username: "fixture" };
const history = ["/a", "/b"].map((workspacePath) => ({
  kind: "remote" as const,
  workspacePath,
  workspaceIdentity: buildRemoteWorkspaceIdentity(workspacePath, fixture),
  target: {
    ...fixture,
    passwordCredentialKey: "shared",
    privateKeyPassphraseCredentialKey: workspacePath,
  },
  lastOpenedAt: 1,
  lastConnectionStatus: "failed" as const,
}));

test("a shared credential survives removal of one workspace and is released only once", () => {
  const first = removeRemoteWorkspaceSessionEntries(history, [history[0]!.workspaceIdentity]);
  assert.deepEqual(first.credentialKeysToDelete, ["/a"]);
  const all = removeRemoteWorkspaceSessionEntries(
    history,
    history.map((item) => item.workspaceIdentity),
  );
  assert.deepEqual(all.credentialKeysToDelete.sort(), ["/a", "/b", "shared"]);
});

test("failed reconnect must not overwrite historical credentials with another target's values", () => {
  const mutation = buildRemoteWorkspaceSessionMutation({
    remoteSessions: history,
    workspacePath: "/a",
    target: { ...fixture, password: "another", privateKeyPassphrase: "another" },
    lastConnectionStatus: "failed",
    touchOpenedAt: false,
  });
  assert.deepEqual(mutation.credentialsToSave, []);
  assert.deepEqual(mutation.entry.target, history[0]!.target);
});

test("failed canonical path lookup with no matching record cannot invent saved credential references", () => {
  const mutation = buildRemoteWorkspaceSessionMutation({
    remoteSessions: history,
    workspacePath: "/canonical",
    target: { ...fixture, password: "another", privateKeyPassphrase: "another" },
    lastConnectionStatus: "failed",
    touchOpenedAt: false,
  });
  assert.equal(mutation.entry.target.kind, "ssh");
  assert.equal(mutation.entry.target.passwordCredentialKey, undefined);
  assert.equal(mutation.entry.target.privateKeyPassphraseCredentialKey, undefined);
  assert.deepEqual(mutation.credentialsToSave, []);
});

test("reconnect uses references actually loaded for that attempt and never re-saves retrieved credentials", async () => {
  const sessionEntry = history[0]!;
  let hostReady: SshReconnectCredentials | undefined;
  for (const [index, item] of history.entries()) {
    let committed = false;
    await reconnectRemoteWorkspaceHistoryEntry({
      sessionEntry: item,
      activateTabByPath: () => false,
      setReconnectingRemoteWorkspaceKeys: () => {},
      loadCredential: async (key) => {
        assert.equal(index, 0);
        return "value-" + key;
      },
      connectRemoteWorkspaceTarget: async () => "session",
      resolveRemoteWorkspaceCanonicalPath: async (_id, path) => path,
      disposeRemoteWorkspaceSession: async () => {},
      bindRemoteWorkspaceSessionContext: async () => {},
      bindRemoteWorkspacePath: () => {},
      bindRemoteWorkspaceIdentity: () => {},
      upsertWorkspaceTab: () => {},
      commitRemoteWorkspaceSessionMutation: async (mutation) => {
        committed = true;
        assert.deepEqual(mutation.credentialsToSave, []);
        assert.equal(mutation.entry.target.kind, "ssh");
        assert.equal(
          mutation.entry.target.passwordCredentialKey,
          sessionEntry.target.passwordCredentialKey,
        );
        assert.equal(
          mutation.entry.target.privateKeyPassphraseCredentialKey,
          sessionEntry.target.privateKeyPassphraseCredentialKey,
        );
        return mutation.entry;
      },
      getRemoteSessions: () => history,
      shouldKeepReconnectedWorkspace: () => !committed,
      logger: { warn: () => {} },
      toast: () => 0,
      options: {
        throwOnFailure: true,
        sshCredentialsOverride: hostReady,
        onSshHostReady: (creds) => {
          hostReady = creds;
        },
      },
    });
    assert.equal(committed, true);
  }
});

test("a different route, private key or additional credential never borrows an old reference", () => {
  const source = { ...history[0]!.target, privateKeyPath: "/fixture/key" };
  const target = {
    ...fixture,
    privateKeyPath: source.privateKeyPath,
    password: "a",
    privateKeyPassphrase: "b",
  };
  for (const change of [
    { privateKeyPath: "/fixture/another" },
    { cloudflareAccess: true as const },
    { password: "changed" },
    { privateKeyPassphrase: "changed" },
  ]) {
    const mutation = buildRemoteWorkspaceSessionMutation({
      remoteSessions: history,
      workspacePath: "/a",
      target: { ...target, ...change },
      loadedCredentials: { source, password: "a", privateKeyPassphrase: "b" },
      lastConnectionStatus: "connected",
      touchOpenedAt: true,
    });
    assert.equal(mutation.credentialsToSave.length, 2);
    assert.equal(mutation.entry.target.kind, "ssh");
    assert.notEqual(mutation.entry.target.passwordCredentialKey, source.passwordCredentialKey);
    assert.notEqual(
      mutation.entry.target.privateKeyPassphraseCredentialKey,
      source.privateKeyPassphraseCredentialKey,
    );
  }
});

test("legacy history uses the same remote identity for display, persistence and removal", () => {
  const first = { kind: "ssh" as const, host: "first.invalid", username: "fixture" };
  const second = { ...first, host: "second.invalid" };
  const settings = appSettingsSchema.parse({
    lastWorkspaceSession: [
      { kind: "local", workspacePath: "/" },
      ...[first, second].map((target) => ({
        kind: "remote",
        workspacePath: "/",
        target,
        lastOpenedAt: 1,
        lastConnectionStatus: "failed",
      })),
    ],
  });
  const entries = getRemoteWorkspaceSessionEntries(settings);
  const firstIdentity = buildRemoteWorkspaceIdentity("/", first);
  const secondIdentity = buildRemoteWorkspaceIdentity("/", second);
  assert.deepEqual(
    entries.map((entry) => entry.workspaceIdentity),
    [firstIdentity, secondIdentity],
  );
  const removal = removeRemoteWorkspaceSessionEntries(entries, [firstIdentity]);
  assert.deepEqual(
    removal.nextRemoteSessions.map((entry) => entry.workspaceIdentity),
    [secondIdentity],
  );
  assert.equal(settings.lastWorkspaceSession?.[1]?.kind, "remote");
  assert.equal("workspaceIdentity" in settings.lastWorkspaceSession![1]!, false);
  assert.deepEqual(
    removeRemoteWorkspaceSessionEntries(removal.nextRemoteSessions, [firstIdentity]),
    {
      nextRemoteSessions: removal.nextRemoteSessions,
      credentialKeysToDelete: [],
    },
  );
});

test("late reconnect failures cannot recreate a removed history entry, while RPC still rejects", async () => {
  for (const throwOnFailure of [false, true]) {
    let writes = 0;
    let toasts = 0;
    const error = new Error("Fixture late reconnect failure");
    const attempt = reconnectRemoteWorkspaceHistoryEntry({
      sessionEntry: {
        kind: "remote",
        workspacePath: "/",
        target: { kind: "ssh", host: "fixture.invalid", username: "fixture" },
        lastOpenedAt: 1,
        lastConnectionStatus: "failed",
      },
      activateTabByPath: () => false,
      setReconnectingRemoteWorkspaceKeys: () => {},
      loadCredential: async () => null,
      connectRemoteWorkspaceTarget: async () => {
        throw error;
      },
      resolveRemoteWorkspaceCanonicalPath: async (_id, path) => path,
      disposeRemoteWorkspaceSession: async () => {},
      bindRemoteWorkspaceSessionContext: async () => {},
      bindRemoteWorkspacePath: () => {},
      bindRemoteWorkspaceIdentity: () => {},
      upsertWorkspaceTab: () => {
        throw new Error("Removed tab must not reopen");
      },
      commitRemoteWorkspaceSessionMutation: async (mutation) => {
        writes++;
        return mutation.entry;
      },
      getRemoteSessions: () => [],
      shouldKeepReconnectedWorkspace: () => false,
      logger: { warn: () => {} },
      toast: () => {
        return ++toasts;
      },
      options: { throwOnFailure },
    });
    if (throwOnFailure) await assert.rejects(attempt, error);
    else await attempt;
    assert.equal(writes, 0);
    assert.equal(toasts, 0);
  }
});
