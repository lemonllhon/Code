import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildStandardChromeInstallations,
  isChromeBrowserExecutable,
} from "./chromeInstallationCandidates.js";
import { resolveChromeExecutablePath } from "./chromeExecutableDiscovery.js";
import { isProfileFileLockError, mapBrowserDataImportFailure } from "./chromeProfileLockError.js";

test("X03 Windows browser discovery includes Edge and deprioritizes Chrome++ sidecar-hooked chrome.exe", async () => {
  const winCandidates = buildStandardChromeInstallations({
    platform: "win32",
    localAppData: "C:\\Users\\demo\\AppData\\Local",
    programFiles: "C:\\Program Files",
    programFilesX86: "C:\\Program Files (x86)",
  });
  assert.ok(winCandidates.some((c) => c.browser === "edge"));
  assert.equal(
    isChromeBrowserExecutable("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"),
    true,
  );

  const dir = await mkdtemp(join(tmpdir(), "lcode-x03-chromeplus-"));
  try {
    const chromeDir = join(dir, "Chrome");
    const edgeDir = join(dir, "Edge");
    await mkdir(chromeDir, { recursive: true });
    await mkdir(edgeDir, { recursive: true });
    const hookedChrome = join(chromeDir, "chrome.exe");
    const cleanEdge = join(edgeDir, "msedge.exe");
    await writeFile(hookedChrome, "");
    await writeFile(join(chromeDir, "version.dll"), "");
    await writeFile(cleanEdge, "");

    const resolved = await resolveChromeExecutablePath({
      platform: "win32",
      env: {},
      installations: [
        { browser: "chrome", userDataDir: dir, executablePaths: [hookedChrome] },
        { browser: "edge", userDataDir: dir, executablePaths: [cleanEdge] },
      ],
      processCommandLines: [],
      registeredExecutablePaths: [],
    });
    assert.equal(resolved, cleanEdge);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("X03 mapBrowserDataImportFailure maps EBUSY/SQLITE_BUSY cookie lock errors to chrome_profile_locked", () => {
  const ebusy = Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  const sqliteBusy = new Error("SQLITE_BUSY: database is locked");
  const unrelated = new Error("unexpected decrypt error");

  assert.equal(isProfileFileLockError(ebusy), true);
  assert.equal(mapBrowserDataImportFailure(ebusy), "chrome_profile_locked");
  assert.equal(mapBrowserDataImportFailure(sqliteBusy), "chrome_profile_locked");
  assert.equal(mapBrowserDataImportFailure(unrelated), "chrome_data_import_failed");
});
