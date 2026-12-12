import assert from "node:assert/strict";
import test from "node:test";
import { lspSettingsChangeSchema, lspSettingsSnapshotSchema } from "./lspSettings.js";

test("Cargo is a one-time confirmed action for a single local manifest, not an arbitrary command", () => {
  const target = { workspacePath: "/repo", root: "/repo" };
  const fetch = { ...target, kind: "fetchCargo", confirmed: true, manifest: "Cargo.toml" };
  for (const manifest of ["Cargo.toml", "子 项目/Cargo.toml", "app-core/Cargo.toml"])
    assert.ok(lspSettingsChangeSchema.safeParse({ ...fetch, manifest }).success);
  for (const change of [
    { confirmed: false },
    { confirmed: undefined },
    { args: [] },
    { url: "https://example.invalid" },
  ])
    assert.ok(!lspSettingsChangeSchema.safeParse({ ...fetch, ...change }).success);
  const snapshot = {
    root: target.root,
    trusted: true,
    enabled: true,
    source: "automatic",
    servers: [],
  };
  assert.ok(
    lspSettingsSnapshotSchema.safeParse({ ...snapshot, cargoManifests: [fetch.manifest] }).success,
  );
  for (const manifest of [
    "/Cargo.toml",
    "../Cargo.toml",
    "a/b/Cargo.toml",
    "a\\b/Cargo.toml",
    "C:/Cargo.toml",
    ".hidden/Cargo.toml",
    "\n/Cargo.toml",
    "Cargo.lock",
  ]) {
    assert.ok(!lspSettingsChangeSchema.safeParse({ ...fetch, manifest }).success);
    assert.ok(
      !lspSettingsSnapshotSchema.safeParse({ ...snapshot, cargoManifests: [manifest] }).success,
    );
  }
});

test("Dart has a managed switch but no install or executable override", () => {
  const target = { workspacePath: "/repo", root: "/repo", id: "dart" };
  assert.ok(lspSettingsChangeSchema.safeParse({ ...target, kind: "server", value: false }).success);
  assert.ok(
    !lspSettingsChangeSchema.safeParse({ ...target, kind: "package", action: "install" }).success,
  );
});
