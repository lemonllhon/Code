import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRemoteWorkspaceIdentity,
  stripRemoteTargetSecrets,
  type AppSettings,
  type RemoteTarget,
} from "@lcode/shared";
import { createProjectWorkspacePreparation } from "./useProjectWorkspacePreparation.js";

function fixture(remoteOrigin = false) {
  const target = {
    kind: "ssh" as const,
    host: "fixture.example.test",
    username: "fixture",
    passwordCredentialKey: "credential-reference",
  };
  const identity = buildRemoteWorkspaceIdentity("/app", target);
  const origin = remoteOrigin
    ? { workspacePath: "/app", workspaceIdentity: identity }
    : { workspacePath: "C:/app" };
  const remote = {
    id: "remote",
    path: "/app",
    label: "",
    role: "",
    description: "",
    enabled: true,
    source: { kind: "remote" as const, deviceId: "device", workspaceIdentity: identity },
  };
  const project = {
    id: "project",
    name: "Mixed",
    revision: 1,
    primaryFolderPath: origin.workspacePath,
    workspaceIdentity: origin.workspaceIdentity,
    primaryMemberId: remoteOrigin ? "remote" : "local",
    sourceFolderPaths: [origin.workspacePath],
    members: [
      {
        id: "local",
        path: "C:/app",
        label: "",
        role: "",
        description: "",
        enabled: true,
        source: { kind: "local" as const },
      },
      remote,
      {
        ...remote,
        id: "remote-sibling",
        path: "/sibling",
        source: {
          ...remote.source,
          workspaceIdentity: buildRemoteWorkspaceIdentity("/sibling", target),
        },
      },
    ],
  };
  const settings = {
    localProjects: [project],
    projectDefinitions: { version: 1, projects: [project] },
    remoteDevices: { version: 1, devices: [{ id: "device", name: "Device", revision: 1, target }] },
  } as unknown as AppSettings;
  const sessions: Array<{ sessionId: string; workspaceIdentity?: string; target: RemoteTarget }> =
    [];
  const connected: unknown[] = [];
  const retained: string[] = [];
  const disposed: string[] = [];
  const bound: unknown[] = [];
  const bindings: Record<string, string> = {};
  const contexts: unknown[] = [];
  const credentials: string[] = [];
  const reconnected: string[] = [];
  const ports: Parameters<typeof createProjectWorkspacePreparation>[0] = {
    getSettings: async () => structuredClone(settings),
    loadCredential: async (key) => {
      credentials.push(key);
      return "fixture-password";
    },
    sessions: () => sessions,
    bindings: () => bindings,
    ownsTab: () => true,
    connect: async (options, _id, context) => {
      connected.push({ options, context });
      const sessionId = `session-${connected.length}`;
      sessions.push({
        sessionId,
        target: stripRemoteTargetSecrets(options),
      });
      return sessionId;
    },
    dispose: async (id) => {
      disposed.push(id);
      const index = sessions.findIndex((session) => session.sessionId === id);
      if (index >= 0) sessions.splice(index, 1);
    },
    retain: (id) => {
      retained.push(id);
    },
    bind: (key, id) => {
      bound.push({ key, id });
      bindings[key] = id;
    },
    bindContext: async (context) => {
      contexts.push(context);
    },
    reconnect: async (key) => {
      reconnected.push(key);
      sessions.push({ sessionId: "desktop-owner", workspaceIdentity: key, target });
    },
    isDesktop: () => true,
  };
  return {
    ports,
    prepare: createProjectWorkspacePreparation(ports),
    origin,
    identity,
    target,
    project,
    settings,
    sessions,
    connected,
    retained,
    disposed,
    bound,
    bindings,
    contexts,
    credentials,
    reconnected,
  };
}

for (const remoteOrigin of [false, true]) {
  test(`explicit ${remoteOrigin ? "remote" : "local"} project opening restores one device without old tabs/history`, async () => {
    const f = fixture(remoteOrigin);
    await f.prepare(f.origin);
    assert.equal(f.connected.length, 1, "same device members share one connection");
    assert.deepEqual(f.credentials, ["credential-reference"]);
    assert.deepEqual(f.retained, ["session-1"]);
    assert.deepEqual(f.disposed, []);
    assert.equal(f.bound.length, remoteOrigin ? 1 : 0);
    await f.prepare(f.origin);
    assert.equal(f.connected.length, 1, "reopening uses the live attachment");
    assert.equal(JSON.stringify(f.settings).includes("fixture-password"), false);
  });
}

for (const remoteOrigin of [true, false]) {
  test(`a ${remoteOrigin ? "remote" : "mixed"} project does not reuse a stale direct attachment for Cloudflare`, async () => {
    const f = fixture(remoteOrigin);
    f.settings.remoteDevices!.devices[0]!.target = { ...f.target, cloudflareAccess: true };
    f.sessions.push({ sessionId: "old-direct", target: f.target });
    await f.prepare(f.origin);
    assert.equal(f.connected.length, 1);
    const current = f.sessions.find((item) => item.sessionId === "session-1")?.target;
    assert.ok(current?.kind === "ssh" && current.cloudflareAccess);
    assert.equal("password" in current, false);
    if (remoteOrigin) assert.equal(f.bindings[f.identity], "session-1");
    await f.prepare(f.origin);
    assert.equal(f.connected.length, 1, "reopening reuses the sanitized tunnel target");
    assert.deepEqual(f.disposed, []);
    assert.ok(f.sessions.some((item) => item.sessionId === "old-direct"));
  });
}

test("the selected SSH route wins over earlier unbound connections for the same authority", async () => {
  const routes = [
    {},
    { cloudflareAccess: true as const },
    { useProxy: true },
    { useProxy: true, proxyProfileId: "office" },
    { useProxy: true, proxyProfileId: "home" },
  ];
  for (const selected of routes) {
    const f = fixture(true);
    f.settings.remoteDevices!.devices[0]!.target = { ...f.target, ...selected };
    const host = { kind: f.target.kind, host: f.target.host, username: f.target.username };
    for (const [index, route] of routes.entries()) {
      if (route !== selected)
        f.sessions.push({ sessionId: `old-${index}`, target: { ...host, ...route } });
    }
    f.sessions.push({ sessionId: "current", target: { ...host, ...selected } });
    await f.prepare(f.origin);
    assert.equal(f.bindings[f.identity], "current");
    assert.deepEqual(f.connected, []);
    assert.deepEqual(f.disposed, []);
  }
});

test("changing a route does not steal the already bound project session", async () => {
  const f = fixture(true);
  f.settings.remoteDevices!.devices[0]!.target = { ...f.target, cloudflareAccess: true };
  f.sessions.push({ sessionId: "in-use", target: f.target });
  f.bindings[f.identity] = "in-use";
  await f.prepare(f.origin);
  assert.equal(f.bindings[f.identity], "in-use");
  assert.equal(f.connected.length, 0);
});

test("a different project cannot inherit the old route from a tab with the same folder", async () => {
  const f = fixture(true);
  f.settings.remoteDevices!.devices[0]!.target = { ...f.target, cloudflareAccess: true };
  f.sessions.push({ sessionId: "in-use", target: f.target });
  f.bindings[f.identity] = "in-use";
  f.ports.ownsTab = (target) => !target.localProjectId;
  const existing = f.prepare(f.origin);
  await assert.rejects(
    f.prepare({ ...f.origin, localProjectId: "second" }),
    /project.open.routeConflict/,
  );
  await existing;
  assert.equal(f.bindings[f.identity], "in-use");
  assert.deepEqual(f.disposed, []);
});

test("mobile reuses the desktop attachment even though the catalog omits the proxy route", async () => {
  const f = fixture(true);
  f.ports.isDesktop = () => false;
  f.settings.remoteDevices!.devices[0]!.target = { ...f.target, cloudflareAccess: true };
  f.sessions.push({
    sessionId: "desktop",
    workspaceIdentity: f.identity,
    target: { kind: f.target.kind, host: f.target.host, username: f.target.username },
  });
  await f.prepare(f.origin);
  assert.equal(f.bindings[f.identity], "desktop");
  assert.deepEqual(f.connected, []);
  assert.deepEqual(f.reconnected, []);
  assert.deepEqual(f.disposed, []);
});

test("an online device without a workspace identity is bound once and reused", async () => {
  const f = fixture(true);
  f.sessions.push({ sessionId: "online-device", target: f.target });
  await f.prepare(f.origin);
  await f.prepare(f.origin);
  assert.equal(f.connected.length, 0);
  assert.deepEqual(f.credentials, []);
  assert.deepEqual(f.contexts, [
    { sessionId: "online-device", workspacePath: "/app", workspaceIdentity: f.identity },
  ]);
  assert.deepEqual(f.bound, [{ key: f.identity, id: "online-device" }]);
  assert.deepEqual(f.disposed, []);
});

for (const remoteOrigin of [false, true]) {
  test(`multiple devices for a ${remoteOrigin ? "remote" : "local"} source connect only the offline devices`, async () => {
    const f = fixture(remoteOrigin);
    f.sessions.push({ sessionId: "online-device", target: f.target });
    for (const suffix of ["two", "three"]) {
      const target = { ...f.target, host: `${suffix}.example.test` };
      const identity = buildRemoteWorkspaceIdentity("/app", target);
      f.settings.remoteDevices!.devices.push({
        id: suffix,
        name: suffix,
        revision: 1,
        target,
      });
      f.project.members.push({
        ...f.project.members[1]!,
        id: suffix,
        source: { kind: "remote", deviceId: suffix, workspaceIdentity: identity },
      });
    }
    await f.prepare(f.origin);
    await f.prepare(f.origin);
    assert.equal(f.connected.length, 2, "three devices and four remote folders need two connects");
    assert.equal(f.contexts.length, remoteOrigin ? 1 : 0);
    assert.deepEqual(f.retained, ["session-1", "session-2"]);
    assert.deepEqual(f.disposed, []);
  });
}

test("a removed profile does not invalidate its online attachment", async () => {
  const f = fixture(true);
  f.sessions.push({ sessionId: "online-device", target: f.target });
  f.settings.remoteDevices!.devices.length = 0;
  await f.prepare(f.origin);
  assert.equal(f.connected.length, 0);
  assert.equal(f.contexts.length, 1);
});

test("binding waits for the original ready ACK and fences configuration changes", async () => {
  const f = fixture(true);
  f.sessions.push({ sessionId: "online-device", target: f.target });
  const ready = Promise.withResolvers<void>();
  f.ports.bindContext = async () => ready.promise;
  const opening = f.prepare(f.origin);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(f.bound, []);
  f.project.revision++;
  ready.resolve();
  await assert.rejects(opening, /project.open.changed/);
  assert.deepEqual(f.disposed, [], "an existing device attachment cannot be disposed");
  assert.deepEqual(f.bound, []);
  await f.prepare(f.origin);
  assert.equal(f.connected.length, 0, "failed binding must release its in-flight claim");
});

test("another source cannot claim the same attachment while its original bind is pending", async () => {
  const f = fixture(true);
  f.sessions.push({ sessionId: "online-device", target: f.target });
  const ready = Promise.withResolvers<void>();
  f.ports.bindContext = async () => ready.promise;
  const opening = f.prepare(f.origin);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const sibling = buildRemoteWorkspaceIdentity("/sibling", f.target);
  await f.prepare({ workspacePath: "/sibling", workspaceIdentity: sibling });
  assert.equal(f.connected.length, 1, "the Host creates a distinct scope on its shared device");
  assert.equal(f.bindings[sibling], "session-1");
  ready.resolve();
  await opening;
  assert.equal(f.bindings[f.identity], "online-device");
});

test("repeated opening joins one in-flight preparation and a failure can be retried", async () => {
  const f = fixture(true);
  const ready = Promise.withResolvers<void>();
  const connect = f.ports.connect;
  f.ports.connect = async (...args) => {
    await ready.promise;
    return connect(...args);
  };
  const a = f.prepare(f.origin);
  assert.equal(f.prepare(f.origin), a);
  ready.resolve();
  await a;
  f.sessions.length = 0;
  f.ports.connect = async () => {
    throw new Error("fixture connection failed");
  };
  await assert.rejects(f.prepare(f.origin), /fixture connection failed/);
  f.ports.connect = connect;
  await f.prepare(f.origin);
  assert.equal(f.connected.length, 2);
});

test("changed device or project only disposes attachments created by this opening", async () => {
  for (const changed of ["project", "device"]) {
    const f = fixture(true);
    const connect = f.ports.connect;
    f.ports.connect = async (...args) => {
      const id = await connect(...args);
      if (changed === "project") f.project.revision++;
      else f.settings.remoteDevices!.devices[0]!.revision++;
      return id;
    };
    await assert.rejects(f.prepare(f.origin), /project.open.changed/);
    assert.deepEqual(f.disposed, ["session-1"]);
    assert.deepEqual(f.retained, []);
    assert.deepEqual(f.bound, []);
  }
});

test("same device on another folder may serve members but cannot replace the source identity", async () => {
  const f = fixture(true);
  f.sessions.push({
    sessionId: "another-project",
    target: f.target,
  });
  f.bindings[buildRemoteWorkspaceIdentity("/other", f.target)] = "another-project";
  await f.prepare(f.origin);
  assert.equal(f.connected.length, 1);
  assert.deepEqual(f.bound, [{ key: f.identity, id: "session-1" }]);
  assert.deepEqual(f.disposed, []);
  const local = fixture(false);
  local.sessions.push({
    sessionId: "another-project",
    target: local.target,
  });
  local.bindings[buildRemoteWorkspaceIdentity("/other", local.target)] = "another-project";
  await local.prepare(local.origin);
  assert.equal(local.connected.length, 0);
});

test("a local project remains local when a remote member has the same path", async () => {
  const f = fixture();
  f.project.primaryFolderPath = "/app";
  f.project.sourceFolderPaths = ["/app"];
  f.project.members[0]!.path = "/app";
  f.sessions.push({ sessionId: "remote", workspaceIdentity: f.identity, target: f.target });
  await f.prepare({ workspacePath: "/app" });
  assert.equal(f.connected.length, 0);
  assert.deepEqual(f.bound, [], "the local source cannot inherit the remote identity");
});

test("a missing or redirected saved device fails before any connection", async () => {
  for (const missing of [false, true]) {
    const f = fixture();
    if (missing) f.settings.remoteDevices!.devices.length = 0;
    else
      (f.settings.remoteDevices!.devices[0]!.target as { host: string }).host =
        "changed.example.test";
    await assert.rejects(f.prepare(f.origin), /project.open.deviceUnavailable/);
    assert.deepEqual(f.connected, []);
  }
});

test("disabled remote members do not connect and mobile delegates existing identities to the desktop owner", async () => {
  const local = fixture();
  local.project.members[1]!.enabled = false;
  local.project.members[2]!.enabled = false;
  await local.prepare(local.origin);
  assert.equal(local.connected.length, 0);
  const mobile = fixture(true);
  mobile.ports.isDesktop = () => false;
  await mobile.prepare(mobile.origin);
  assert.equal(mobile.connected.length, 0);
  assert.deepEqual(mobile.reconnected, [mobile.identity]);
});
