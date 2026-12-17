import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readInstalledPluginRoots } from "./installedPluginRoots.js";

test("readInstalledPluginRoots rebases migrated dataBaseDir installPath onto current pluginStorageRoot", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-host-plugin-roots-"));
  t.after(() => rm(base, { recursive: true, force: true }));

  const oldRoot = join(base, "old-home", ".lcode", "cli", "plugins");
  const newRoot = join(base, "new-home", ".lcode", "cli", "plugins");
  const migratedPluginDir = join(newRoot, "cache", "official", "role-pack", "2.1.0");
  await mkdir(migratedPluginDir, { recursive: true });

  await writeFile(
    join(newRoot, "installed_plugins.json"),
    JSON.stringify({
      version: 1,
      plugins: [
        {
          id: "role-pack@official",
          marketplace: "official",
          installPath: join(oldRoot, "cache", "official", "role-pack", "2.1.0"),
        },
      ],
    }),
    "utf8",
  );

  const roots = await readInstalledPluginRoots(newRoot);
  assert.deepEqual(roots, [
    {
      defaultEnabled: false,
      marketplace: "official",
      rootPath: migratedPluginDir,
    },
  ]);
});
