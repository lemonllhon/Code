import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveOfficialPluginsDir, resolveWorkspacePackageDirs } from "./stageCli.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

test("stageCli resolves migrated official plugins directory and workspace package map", async () => {
  const officialPluginsDir = resolveOfficialPluginsDir(repoRoot);
  const entries = await readdir(officialPluginsDir, { withFileTypes: true });
  const stagedPluginNames = entries
    .filter((entry) => entry.isDirectory() && entry.name.endsWith("-plugin"))
    .map((entry) => entry.name)
    .filter((name) => name !== "superpowers-plugin")
    .sort();

  assert.deepEqual(stagedPluginNames, [
    "browser-use-plugin",
    "lcode-cua-plugin",
    "lcode-guide-plugin",
    "lemon-video-studio-plugin",
    "lemon-workflow-plugin",
    "plugin-creator-plugin",
    "skill-creator-plugin",
  ]);

  const workspacePackages = await resolveWorkspacePackageDirs(repoRoot);
  assert.ok(workspacePackages.has("@lcode/cli"));
  assert.ok(workspacePackages.has("@lcode/browser-use-plugin"));
  assert.ok(workspacePackages.has("@lcode/lcode-cua-plugin"));
  assert.ok(workspacePackages.has("@lcode/server-cli"));
});
