import assert from "node:assert/strict";
import test from "node:test";
import { lspSettingsChangeSchema, lspSettingsSnapshotSchema } from "./lspSettings.js";
import { lspWorkspaceStatusesRequestSchema, lspWorkspaceStatusSchema } from "./lspSettings.js";
import { lcodeLspConnectionsChangedSchema } from "../../lcode-protocol/index.js";

test("LSP connection telemetry carries no command or unvalidated authority", () => {
  const connection = { root: "/repo", serverId: "typescript" };
  const snapshot = { sequence: 1, connections: [connection] };
  assert.ok(lcodeLspConnectionsChangedSchema.safeParse(snapshot).success);
  for (const invalid of [
    { sequence: 0 },
    { connections: [{ ...connection, command: "private" }] },
    { connections: [{ ...connection, root: "" }] },
  ]) {
    assert.ok(!lcodeLspConnectionsChangedSchema.safeParse({ ...snapshot, ...invalid }).success);
  }
  const target = { workspacePaths: ["/repo"] };
  assert.ok(
    !lspWorkspaceStatusesRequestSchema.safeParse({ ...target, workspaceIdentity: "remote" })
      .success,
  );
  assert.ok(!lspWorkspaceStatusSchema.safeParse({ workspacePath: "/repo", running: true }).success);
});

test("automatic dependency downloads require global opt-in, never a renderer-selected command or manifest", () => {
  const target = { workspacePath: "/repo", root: "/repo" };
  const change = { ...target, kind: "autoFetchDependencies" };
  const enable = { ...change, value: true, confirmed: true };
  const retry = { ...target, kind: "retryDependencies" };
  for (const request of [enable, { ...change, value: false }, retry]) {
    assert.ok(lspSettingsChangeSchema.safeParse(request).success);
    for (const extra of [
      { manifest: "Cargo.toml" },
      { command: "cargo" },
      { args: [] },
      { url: "https://example.invalid" },
      { workspaceIdentity: "remote" },
    ])
      assert.ok(!lspSettingsChangeSchema.safeParse({ ...request, ...extra }).success);
  }
  for (const request of [
    { ...change, value: true },
    { ...enable, confirmed: false },
    { ...enable, value: false },
    { ...target, kind: "fetchCargo", confirmed: true, manifest: "Cargo.toml" },
  ])
    assert.ok(!lspSettingsChangeSchema.safeParse(request).success);
  const snapshot = {
    root: target.root,
    trusted: true,
    enabled: true,
    source: "automatic",
    servers: [],
  };
  assert.equal(lspSettingsSnapshotSchema.parse(snapshot).autoFetchDependencies, undefined);
  for (const dependencyStatus of ["checking", "fetching", "ready", "failed"]) {
    assert.ok(
      lspSettingsSnapshotSchema.safeParse({
        ...snapshot,
        autoFetchDependencies: true,
        dependencyStatus,
      }).success,
    );
  }
  for (const extra of [
    { dependencyStatus: "private error" },
    { autoFetchDependencies: "yes" },
    { cargoManifests: ["Cargo.toml"] },
  ])
    assert.ok(!lspSettingsSnapshotSchema.safeParse({ ...snapshot, ...extra }).success);
});

test("Dart is an optional managed package while built-in servers reject package actions and executable overrides", () => {
  const dart = { workspacePath: "/repo", root: "/repo", id: "dart" };
  assert.ok(lspSettingsChangeSchema.safeParse({ ...dart, kind: "server", value: false }).success);
  for (const action of ["install", "update", "uninstall"]) {
    assert.ok(lspSettingsChangeSchema.safeParse({ ...dart, kind: "package", action }).success);
  }
  assert.ok(
    lspSettingsChangeSchema.safeParse({
      ...dart,
      kind: "package",
      action: "import",
      directory: "/offline/dart",
    }).success,
  );
  for (const extra of [{ command: "dart" }, { args: [] }, { url: "https://example.invalid" }]) {
    assert.ok(
      !lspSettingsChangeSchema.safeParse({ ...dart, kind: "package", action: "install", ...extra })
        .success,
    );
  }
  for (const builtIn of ["typescript", "react"]) {
    const target = { workspacePath: "/repo", root: "/repo", id: builtIn };
    assert.ok(
      lspSettingsChangeSchema.safeParse({ ...target, kind: "server", value: false }).success,
    );
    assert.ok(
      !lspSettingsChangeSchema.safeParse({ ...target, kind: "package", action: "install" }).success,
    );
  }
});
