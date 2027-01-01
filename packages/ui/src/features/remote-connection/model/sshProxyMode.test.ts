import assert from "node:assert/strict";
import test from "node:test";
import {
  appSettingsSchema,
  remoteDeviceTargetSchema,
  stripRemoteTargetSecrets,
} from "@lcode/shared";
import { buildRemoteTarget } from "./remoteConnectionWizard.js";
import {
  createRemoteTargetFromSnapshot,
  buildRemoteWorkspaceSessionMutation,
} from "./remoteWorkspaceHistory.js";

const form = {
  kind: "ssh" as const,
  host: "fixture.invalid",
  port: "22",
  username: "fixture",
  sshAuthMethod: "password" as const,
  password: "fixture-secret",
  privateKeyPath: "",
  privateKeyPassphrase: "",
  wslDistro: "",
  dockerContainer: "",
};
const intl = { formatMessage: ({ id }: { id: string }) => id };

test("unresolved alias settings can never be serialized as a direct connection", () => {
  for (const directive of ["ProxyJump", "ProxyCommand"] as const) {
    const result = buildRemoteTarget(intl, {
      ...form,
      sshProxySelection: { kind: "unselected", directive },
    });
    assert.deepEqual(result, { errorMessage: "ssh.proxy.choose" });
  }
});

test("SSH form rejects invalid ports and blank required fields before connecting", () => {
  for (const port of ["0", "-1", "65536", "22.5", "2e1", "0x16", "22a"]) {
    assert.deepEqual(buildRemoteTarget(intl, { ...form, port }), {
      errorMessage: "ssh.validation.invalidPort",
    });
  }
  for (const field of ["host", "username", "password"]) {
    const result = buildRemoteTarget(intl, { ...form, [field]: "  " });
    assert.equal(result.target, undefined);
    assert.equal(
      result.errorMessage,
      field === "password" ? "ssh.validation.passwordRequired" : "ssh.validation.required",
    );
  }
  assert.deepEqual(
    buildRemoteTarget(intl, {
      ...form,
      sshAuthMethod: "privateKey",
      privateKeyPath: "  ",
    }),
    { errorMessage: "ssh.validation.privateKeyRequired" },
  );
});

test("SSH normalizes destination fields without trimming passwords or key passphrases", () => {
  for (const port of ["", "  ", "1", " 65535 "]) {
    const { target } = buildRemoteTarget(intl, {
      ...form,
      host: " example.invalid ",
      username: " alice ",
      port,
      password: " pass ",
    });
    assert.ok(target?.kind === "ssh");
    assert.equal(target.port, port.trim() ? Number(port) : undefined);
    assert.equal(target.host, "example.invalid");
    assert.equal(target.username, "alice");
    assert.equal(target.password, " pass ");
  }
  const { target } = buildRemoteTarget(intl, {
    ...form,
    sshAuthMethod: "privateKey",
    privateKeyPath: " /fixture/key ",
    privateKeyPassphrase: " pass ",
  });
  assert.ok(target?.kind === "ssh");
  assert.equal(target.privateKeyPath, "/fixture/key");
  assert.equal(target.privateKeyPassphrase, " pass ");
});

test("Cloudflare Access survives device and workspace restore without a settings proxy", () => {
  const { target } = buildRemoteTarget(intl, {
    ...form,
    selectedSshConfigAlias: "tunnel",
    sshProxySelection: { kind: "cloudflare" },
  });
  assert.ok(target?.kind === "ssh");
  assert.equal(target.cloudflareAccess, true);
  assert.equal("useProxy" in target, false);
  assert.equal("proxyProfileId" in target, false);
  const device = remoteDeviceTargetSchema.parse(stripRemoteTargetSecrets(target));
  assert.ok(device.kind === "ssh" && device.cloudflareAccess);
  const { entry } = buildRemoteWorkspaceSessionMutation({
    remoteSessions: [],
    workspacePath: "/fixture",
    target,
    lastConnectionStatus: "connected",
    touchOpenedAt: true,
  });
  const saved = appSettingsSchema.parse({ lastWorkspaceSession: [entry] }).lastWorkspaceSession[0];
  assert.ok(saved?.kind === "remote");
  assert.equal(JSON.stringify(saved).includes("fixture-secret"), false);
  const restored = createRemoteTargetFromSnapshot(saved.target, {
    password: form.password,
    privateKeyPassphrase: null,
  });
  assert.ok(restored.kind === "ssh");
  assert.equal(restored.sshConfigAlias, "tunnel");
  assert.equal(restored.cloudflareAccess, true);
  assert.equal("useProxy" in restored, false);
  assert.equal("proxyProfileId" in restored, false);
});

test("SSH proxy selection submits and restores the saved profile ID without credentials", () => {
  const { target } = buildRemoteTarget(intl, {
    ...form,
    sshProxySelection: { kind: "profile", profileId: "fixture-profile" },
  });
  assert.equal(target?.kind === "ssh" && target.useProxy, true);
  assert.equal(target?.kind === "ssh" && target.proxyProfileId, "fixture-profile");
  assert.ok(target);
  const mutation = buildRemoteWorkspaceSessionMutation({
    remoteSessions: [],
    workspacePath: "/fixture",
    target,
    lastConnectionStatus: "connected",
    touchOpenedAt: true,
  });
  assert.equal(mutation.entry.target.kind === "ssh" && mutation.entry.target.useProxy, true);
  assert.equal(
    mutation.entry.target.kind === "ssh" && mutation.entry.target.proxyProfileId,
    "fixture-profile",
  );
  const saved = appSettingsSchema.parse({ lastWorkspaceSession: [mutation.entry] });
  assert.equal(
    saved.lastWorkspaceSession[0]?.kind === "remote" &&
      saved.lastWorkspaceSession[0].target.kind === "ssh" &&
      saved.lastWorkspaceSession[0].target.useProxy,
    true,
  );
  assert.equal(
    saved.lastWorkspaceSession[0]?.kind === "remote" &&
      saved.lastWorkspaceSession[0].target.kind === "ssh" &&
      saved.lastWorkspaceSession[0].target.proxyProfileId,
    "fixture-profile",
  );
  assert.equal(
    appSettingsSchema.safeParse({
      lastWorkspaceSession: [
        { ...mutation.entry, target: { ...mutation.entry.target, proxyProfileId: "" } },
      ],
    }).success,
    false,
  );
  assert.equal(
    appSettingsSchema.safeParse({
      lastWorkspaceSession: [
        { ...mutation.entry, target: { ...mutation.entry.target, useProxy: "true" } },
      ],
    }).success,
    false,
  );
  assert.equal(JSON.stringify(mutation.entry).includes("fixture-secret"), false);
  const restored = createRemoteTargetFromSnapshot(mutation.entry.target, {
    password: null,
    privateKeyPassphrase: null,
  });
  assert.equal(restored.kind === "ssh" && restored.useProxy, true);
  assert.equal(restored.kind === "ssh" && restored.proxyProfileId, "fixture-profile");
  const direct = buildRemoteTarget(intl, {
    ...form,
    sshProxySelection: { kind: "direct" },
  }).target;
  assert.equal(direct?.kind === "ssh" && Boolean(direct.useProxy), false);
  assert.equal(direct?.kind === "ssh" && direct.proxyProfileId, undefined);
  const defaultProxy = buildRemoteTarget(intl, {
    ...form,
    sshProxySelection: { kind: "default" },
  }).target;
  assert.equal(defaultProxy?.kind === "ssh" && defaultProxy.useProxy, true);
  assert.equal(defaultProxy?.kind === "ssh" && defaultProxy.proxyProfileId, undefined);
  const legacy = createRemoteTargetFromSnapshot(
    { kind: "ssh", host: "fixture.invalid", username: "fixture" },
    { password: null, privateKeyPassphrase: null },
  );
  assert.equal(legacy.kind === "ssh" && Boolean(legacy.useProxy), false);
});
