import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { uninstallMarketplacePlugin } from "./marketplace-install.js";
import {
  loadInstalledPluginsSync,
  resolveInstalledPluginRoot,
} from "./marketplace-installed-storage.js";

test("loadInstalledPluginsSync rebases migrated dataBaseDir installPath and uninstall never deletes outside storageRoot", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-plugin-relocation-"));
  t.after(() => rm(base, { recursive: true, force: true }));

  const oldPluginsRoot = join(base, "old-data", ".lcode", "cli", "plugins");
  const newPluginsRoot = join(base, "new-data", ".lcode", "cli", "plugins");
  const relativeCache = join("cache", "official", "demo-plugin", "1.0.0");
  const oldInstallPath = join(oldPluginsRoot, relativeCache);
  const newInstallPath = join(newPluginsRoot, relativeCache);
  const externalUntrackedPath = join(base, "external-backup", "custom-plugin");

  await mkdir(oldInstallPath, { recursive: true });
  await mkdir(newInstallPath, { recursive: true });
  await mkdir(externalUntrackedPath, { recursive: true });
  await writeFile(join(oldInstallPath, "marker.txt"), "old-copy", "utf8");
  await writeFile(join(newInstallPath, "marker.txt"), "new-copy", "utf8");
  await writeFile(join(externalUntrackedPath, "marker.txt"), "external-copy", "utf8");

  await writeFile(
    join(newPluginsRoot, "installed_plugins.json"),
    JSON.stringify(
      {
        version: 1,
        plugins: [
          {
            id: "demo-plugin@official",
            name: "demo-plugin",
            marketplace: "official",
            version: "1.0.0",
            installPath: oldInstallPath,
            installedAt: "2026-12-01T00:00:00.000Z",
            scope: "user",
          },
          {
            id: "custom-plugin@local",
            name: "custom-plugin",
            marketplace: "local",
            version: "1.0.0",
            installPath: externalUntrackedPath,
            installedAt: "2026-12-01T00:00:00.000Z",
            scope: "user",
          },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  const loaded = loadInstalledPluginsSync(newPluginsRoot);
  const migratedRecord = loaded.plugins.find((p) => p.id === "demo-plugin@official");
  assert.ok(migratedRecord);
  assert.equal(migratedRecord.installPath, newInstallPath);
  assert.equal(resolveInstalledPluginRoot(newPluginsRoot, migratedRecord), newInstallPath);

  await uninstallMarketplacePlugin({
    pluginId: "demo-plugin@official",
    storageRoot: newPluginsRoot,
    removeCache: true,
  });
  await assert.rejects(readFile(join(newInstallPath, "marker.txt"), "utf8"), { code: "ENOENT" });
  assert.equal(await readFile(join(oldInstallPath, "marker.txt"), "utf8"), "old-copy");

  await uninstallMarketplacePlugin({
    pluginId: "custom-plugin@local",
    storageRoot: newPluginsRoot,
    removeCache: true,
  });
  assert.equal(await readFile(join(externalUntrackedPath, "marker.txt"), "utf8"), "external-copy");
});
