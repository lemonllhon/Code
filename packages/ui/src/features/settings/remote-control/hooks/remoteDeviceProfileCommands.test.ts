import assert from "node:assert/strict";
import test from "node:test";
import type {
  RemoteDeviceDefinition,
  RemoteDeviceMutationRequest,
  RemoteDeviceMutationResult,
  RemoteWorkspaceSessionEntry,
} from "@lcode/shared";
import { createRemoteDeviceProfileCommands } from "./remoteDeviceProfileCommands.js";

const ssh = {
  kind: "ssh" as const,
  username: "fixture",
  host: "device.invalid",
  privateKeyPath: "/key",
};
const profile: RemoteDeviceDefinition = {
  id: "device",
  revision: 1,
  name: "Fixture",
  target: {
    ...ssh,
    passwordCredentialKey: "password",
    privateKeyPassphraseCredentialKey: "phrase",
  },
};
const intent = { deviceId: profile.id, profile };
const target = { ...ssh, password: "old", privateKeyPassphrase: "phrase-old" };

function fixture() {
  const values = new Map([
    ["password", "old"],
    ["phrase", "phrase-old"],
  ]);
  const saves: string[] = [];
  const requests: RemoteDeviceMutationRequest[] = [];
  const receipts = new Map<string, RemoteDeviceMutationResult>();
  const devices = [profile];
  const history: RemoteWorkspaceSessionEntry[] = [];
  let fault: "lost" | "conflict" | "write" | undefined;
  const commands = createRemoteDeviceProfileCommands({
    getRemoteSessions: () => history,
    getSettings: async () => ({ remoteDevices: { version: 1, devices }, lastWorkspaceSession: [] }),
    remove: async (key) => {
      values.delete(key);
    },
    save: async (key, value) => {
      saves.push(key);
      values.set(key, value);
      if (fault === "write" && saves.length === 2) throw new Error("write error");
    },
    load: async (key) => values.get(key) ?? null,
    warn: () => {},
    mutate: async (request) => {
      requests.push(request);
      const receipt = receipts.get(request.operationId);
      if (receipt) return receipt;
      if (fault === "conflict") return { status: "conflict", device: profile, reason: "changed" };
      const current = devices.findIndex((item) => item.id === request.deviceId);
      if (current >= 0) devices.splice(current, 1);
      const device =
        request.type === "remove"
          ? null
          : {
              id: request.deviceId,
              name: request.name,
              target: request.target,
              revision: (request.expectedRevision ?? 0) + 1,
            };
      if (device) devices.push(device);
      const result: RemoteDeviceMutationResult = { status: "applied", device };
      receipts.set(request.operationId, result);
      if (fault === "lost") throw new Error("lost");
      return result;
    },
  });
  return {
    commands,
    values,
    saves,
    requests,
    history,
    devices,
    fail: (reason?: typeof fault) => {
      fault = reason;
    },
  };
}

test("editing only the route reuses stored references and a changed password replaces only its own key", async () => {
  const { commands, values, saves } = fixture();
  const edited = await commands.saveConnected({ ...target, cloudflareAccess: true }, intent);
  assert.deepEqual(saves, []);
  assert.equal(edited.target.kind, "ssh");
  assert.equal(edited.target.passwordCredentialKey, "password");
  const changed = await commands.saveConnected(
    { ...target, password: "new" },
    { ...intent, profile: edited },
  );
  assert.equal(changed.target.kind, "ssh");
  assert.equal(changed.target.privateKeyPassphraseCredentialKey, "phrase");
  assert.equal(saves.length, 1);
  assert.equal(values.has("password"), false);
  assert.equal(values.get(changed.target.passwordCredentialKey!), "new");
});

test("removal preserves history and other devices' references, even after a lost acknowledgement", async () => {
  const { commands, values, requests, history, devices, fail } = fixture();
  history.push({
    kind: "remote",
    workspacePath: "/a",
    target: { ...ssh, passwordCredentialKey: "password" },
    lastOpenedAt: 1,
    lastConnectionStatus: "connected",
  });
  devices.push({
    ...profile,
    id: "other",
    target: { ...ssh, host: "other.invalid", privateKeyPassphraseCredentialKey: "phrase" },
  });
  fail("lost");
  await assert.rejects(commands.removeProfile(profile), /lost/);
  assert.equal(values.size, 2);
  fail();
  await commands.removeProfile(profile);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(values.size, 2);
  await commands.removeProfile(devices[0]!);
  assert.deepEqual([...values.keys()], ["password"]);
});

test("unknown response retries the same command without writing credentials again", async () => {
  const { commands, values, saves, requests, fail } = fixture();
  const edit = { ...target, password: "new" };
  fail("lost");
  await assert.rejects(commands.saveConnected(edit, intent), /lost/);
  assert.equal(values.size, 3);
  fail();
  await commands.saveConnected(edit, intent);
  assert.equal(values.size, 2);
  assert.equal(saves.length, 1);
  assert.deepEqual(requests[0], requests[1]);
});

test("a definite conflict or credential staging error releases only fresh device keys", async () => {
  for (const mode of ["conflict", "write"] as const) {
    const { commands, values, requests, fail } = fixture();
    fail(mode);
    const edit = { ...target, password: "different", privateKeyPassphrase: "different-phrase" };
    await assert.rejects(commands.saveConnected(edit, intent), /changed|write error/);
    assert.deepEqual(
      [...values.entries()],
      [
        ["password", "old"],
        ["phrase", "phrase-old"],
      ],
    );
    fail();
    await commands.saveConnected(edit, intent);
    if (mode === "conflict") assert.notEqual(requests[0]!.operationId, requests[1]!.operationId);
  }
});

test("another address or private key never shares the previous device's key passphrase", async () => {
  for (const change of [{ host: "different.invalid" }, { privateKeyPath: "/different" }]) {
    const { commands, values } = fixture();
    const result = await commands.saveConnected({ ...target, ...change }, intent);
    assert.equal(result.target.kind, "ssh");
    assert.notEqual(result.target.privateKeyPassphraseCredentialKey, "phrase");
    if (change.host) {
      assert.notEqual(result.target.passwordCredentialKey, "password");
      assert.equal(values.get("password"), "old");
      assert.equal(values.get("phrase"), "phrase-old");
    }
  }
});
