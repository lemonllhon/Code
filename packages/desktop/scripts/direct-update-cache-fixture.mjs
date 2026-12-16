import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 为 Electron E2E 生成隔离 profile 并预置三端差量基线与 *-updater/pending 缓存夹具。 */
export async function writeDirectUpdateElectronProfile({
  automatic,
  directory,
  isMac,
  manifestUrl,
  profile,
  userData,
  version,
}) {
  await mkdir(profile);
  await writeFile(
    join(profile, "package.json"),
    JSON.stringify({ name: "direct-update-fixture", version, main: "main.cjs" }),
  );
  await writeFile(join(profile, "app-update.yml"), "updaterCacheDirName: fixture-updater\n");
  await writeFile(
    join(profile, "main.cjs"),
    `const {app,BrowserWindow,ipcMain}=require('electron');
     process.on('uncaughtException',error=>{console.error(error);app.exit(1)});
     process.on('unhandledRejection',error=>{console.error(error);app.exit(1)});
     app.setPath('userData',${JSON.stringify(userData)});
     app.disableHardwareAcceleration();
     Object.defineProperty(app,'isPackaged',{value:true});
     const nativeUpdater=require('electron-updater').autoUpdater;
     globalThis.nativeUpdater=nativeUpdater;
     nativeUpdater.updateConfigPath=${JSON.stringify(join(profile, "app-update.yml"))};
     const update=require(${JSON.stringify(join(directory, isMac ? "mac-updater.cjs" : "updater.cjs"))});
     globalThis.update=update;
     let autoDownloads=${automatic};
     app.whenReady().then(async()=>{
       const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,
         preload:${JSON.stringify(join(directory, "preload.cjs"))}}});
       ipcMain.handle('fixture:check',()=>update.checkForUpdateMenuClick(win));
       ipcMain.handle('fixture:state',()=>update.getAutoUpdaterState());
       ipcMain.handle('fixture:preferences',()=>({autoDownloadAndInstallUpdates:autoDownloads}));
       ipcMain.handle('fixture:set-preferences',(_event,enabled)=>{autoDownloads=enabled});
       await win.loadFile(${JSON.stringify(join(directory, "index.html"))});
       await update.initAutoUpdater({updateFeedSource:{url:${JSON.stringify(manifestUrl)}},
         settingService:{get:async()=>({autoDownloadAndInstallUpdates:autoDownloads}),update:async()=>{}}});
     });`,
  );
}

export async function seedDirectUpdateDifferentialBaseline({
  differential,
  isMac,
  mode,
  version,
  userData,
  updaterCacheDir,
  artifactFileName,
  oldInstallerBytes,
  staleBlockMapBytes,
}) {
  if (!differential) return;
  const baseline = isMac ? join(userData, "updates", `mac-${version}`) : updaterCacheDir;
  await mkdir(baseline, { recursive: true });
  await writeFile(join(baseline, isMac ? artifactFileName : "installer.exe"), oldInstallerBytes);
  if (mode === "stale-current-blockmap") {
    // 模拟用户手动运行新版 NSIS 覆盖安装后残留了旧版尺寸失配的 current.blockmap。
    await writeFile(join(baseline, "current.blockmap"), staleBlockMapBytes);
  }
}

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
  } else if (mode === "stale-current-blockmap") {
    assert.deepEqual((await readdir(updaterCacheDir)).sort(), ["installer.exe"]);
  } else if (mode === "pending-future") {
    assert.deepEqual((await readdir(pendingDir)).sort(), [
      "LCode-8.12.3-win-x64.exe",
      "update-info.json",
    ]);
  }
}
