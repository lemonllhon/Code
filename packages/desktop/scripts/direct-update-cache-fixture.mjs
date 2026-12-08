import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 为 Electron E2E 预置 *-updater/pending 缓存夹具，覆盖已安装回收与未来包保留。 */
export async function seedDirectUpdatePendingCache({
  mode,
  version,
  updaterCacheDir,
  bytes,
  sha512,
}) {
  const pendingDir = join(updaterCacheDir, "pending");
  if (mode === "delta") {
    await mkdir(pendingDir, { recursive: true });
    await writeFile(join(pendingDir, `LCode-${version}-win-x64.exe`), "installed");
    await writeFile(join(pendingDir, "LCode-3.25.0-win-x64.exe"), "older");
    await writeFile(join(pendingDir, "temp-LCode-8.12.3-win-x64.exe"), "partial");
    await writeFile(join(pendingDir, "current.blockmap"), "stale-blockmap");
    await writeFile(
      join(pendingDir, "update-info.json"),
      JSON.stringify({
        fileName: `LCode-${version}-win-x64.exe`,
        sha512: "installed-sha512",
        isAdminRightsRequired: false,
      }),
    );
  } else if (mode === "pending-future") {
    await mkdir(pendingDir, { recursive: true });
    await writeFile(join(pendingDir, "LCode-8.12.3-win-x64.exe"), bytes);
    await writeFile(join(pendingDir, `LCode-${version}-win-x64.exe`), "installed");
    await writeFile(join(pendingDir, "temp-LCode-8.12.3-win-x64.exe"), "partial");
    await writeFile(
      join(pendingDir, "update-info.json"),
      JSON.stringify({
        fileName: "LCode-8.12.3-win-x64.exe",
        sha512,
        isAdminRightsRequired: false,
      }),
    );
  }
}

export async function assertDirectUpdatePendingCacheAfterStartup({ mode, updaterCacheDir }) {
  const pendingDir = join(updaterCacheDir, "pending");
  if (mode === "delta") {
    assert.deepEqual(await readdir(pendingDir), []);
    assert.deepEqual((await readdir(updaterCacheDir)).sort(), ["installer.exe", "pending"]);
  } else if (mode === "pending-future") {
    assert.deepEqual((await readdir(pendingDir)).sort(), [
      "LCode-8.12.3-win-x64.exe",
      "update-info.json",
    ]);
  }
}
