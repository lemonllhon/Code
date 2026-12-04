import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  resolveOfficialPluginCacheRoots,
  scanOfficialPluginCacheRoots,
} from "./officialPluginCache.js";

test("resolveOfficialPluginCacheRoots reads bundled-marketplace.json and rejects traversal", async (t) => {
  const storageRoot = await mkdtemp(join(tmpdir(), "lcode-official-cache-"));
  t.after(() => rm(storageRoot, { recursive: true, force: true }));

  const cacheBase = join(storageRoot, "cache", "lcode-plugins-official");
  const validRoot = join(cacheBase, "lemon-workflow", "0.1.1");
  const olderRoot = join(cacheBase, "lemon-workflow", "0.1.0");
  await mkdir(validRoot, { recursive: true });
  await mkdir(olderRoot, { recursive: true });

  const bundledDir = join(storageRoot, "marketplaces", "zcode-plugins-official");
  await mkdir(bundledDir, { recursive: true });
  await writeFile(
    join(bundledDir, "bundled-marketplace.json"),
    JSON.stringify({
      version: 1,
      manifest: {
        plugins: [
          { name: "lemon-workflow", cachePath: validRoot },
          { name: "escaped", cachePath: join(storageRoot, "outside") },
        ],
      },
    }),
    "utf8",
  );

  const roots = await resolveOfficialPluginCacheRoots(storageRoot);
  assert.deepEqual(
    roots.map((r) => resolve(r)),
    [resolve(validRoot)],
  );
});

test("scanOfficialPluginCacheRoots scans lcode-plugins-official, skips transient dirs, and picks highest numeric version", async (t) => {
  const storageRoot = await mkdtemp(join(tmpdir(), "lcode-official-scan-"));
  t.after(() => rm(storageRoot, { recursive: true, force: true }));

  const cacheBase = join(storageRoot, "cache", "lcode-plugins-official");
  const v1 = join(cacheBase, "plugin-creator", "0.2.0");
  const v2 = join(cacheBase, "plugin-creator", "0.10.0");
  const tmpStaging = join(cacheBase, "plugin-creator", "0.99.0.tmp");
  const legacyBase = join(storageRoot, "cache", "zcode-plugins-official", "stale", "1.0.0");

  await mkdir(v1, { recursive: true });
  await mkdir(v2, { recursive: true });
  await mkdir(tmpStaging, { recursive: true });
  await mkdir(legacyBase, { recursive: true });

  const scanned = await scanOfficialPluginCacheRoots(storageRoot);
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0]?.name, "plugin-creator");
  assert.deepEqual(
    scanned[0]?.versionRoots.map((r) => resolve(r)),
    [resolve(v2), resolve(v1)],
  );

  const resolved = await resolveOfficialPluginCacheRoots(storageRoot);
  assert.deepEqual(
    resolved.map((r) => resolve(r)),
    [resolve(v2)],
  );
});
