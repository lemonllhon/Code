import assert from "node:assert/strict";
import test from "node:test";
import { lspSettingsChangeSchema, lspSettingsSnapshotSchema } from "./lspSettings.js";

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

test("Dart has a managed switch but no install or executable override", () => {
  const target = { workspacePath: "/repo", root: "/repo", id: "dart" };
  assert.ok(lspSettingsChangeSchema.safeParse({ ...target, kind: "server", value: false }).success);
  assert.ok(
    !lspSettingsChangeSchema.safeParse({ ...target, kind: "package", action: "install" }).success,
  );
});
