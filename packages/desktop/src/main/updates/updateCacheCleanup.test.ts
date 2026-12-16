import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import {
  cleanupElectronUpdaterCache,
  cleanupInstalledUpdateCache,
  cleanupStartupUpdateCaches,
  extractInstallerVersionFromFileName,
  resolveElectronUpdaterCacheDir,
  resolveElectronUpdaterConfigPath,
} from "./updateCacheCleanup.js";
import { reconcileWindowsDifferentialBaseline } from "./windowsDifferentialBaseline.js";

function makeGzipBlockMap(sizes: number[]): Buffer {
  return gzipSync(
    JSON.stringify({
      version: "2",
      files: [{ name: "file", offset: 0, sizes, checksums: sizes.map((_, i) => `sum-${i}`) }],
    }),
  );
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-update-cleanup-"));
  const directory = join(root, "updates");
  t.after(async () => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  const add = async (name: string) => {
    await mkdir(join(directory, name), { recursive: true });
    await writeFile(join(directory, name, "package"), name);
  };
  return { root, directory, add };
}

test("三平台成功启动后清空已安装缓存，保留未来待安装版本并且幂等", async (t) => {
  for (const platform of ["mac", "win", "linux"]) {
    const f = await fixture(t);
    for (const version of ["3.18.7", "3.19.4", "3.19.9", "3.19.10"])
      await f.add(`${platform}-${version}`);
    await cleanupInstalledUpdateCache(f.directory, "3.19.9");
    assert.deepEqual(await readdir(f.directory), [`${platform}-3.19.10`]);
    await cleanupInstalledUpdateCache(f.directory, "3.19.10");
    assert.deepEqual(await readdir(f.directory), []);
    await cleanupInstalledUpdateCache(f.directory, "3.19.10");
  }
});

test("preview 按 semver 排序，不删除未知目录、普通文件和非法版本", async (t) => {
  const f = await fixture(t);
  for (const name of [
    "mac-3.20.0-preview.1",
    "mac-3.20.0-preview.2",
    "mac-3.20.0",
    "mac-invalid",
    "other-1.0.0",
  ])
    await f.add(name);
  await writeFile(join(f.directory, "win-1.0.0"), "ordinary file");
  await cleanupInstalledUpdateCache(f.directory, "3.20.0-preview.2");
  assert.deepEqual((await readdir(f.directory)).sort(), [
    "mac-3.20.0",
    "mac-invalid",
    "other-1.0.0",
    "win-1.0.0",
  ]);
  await cleanupInstalledUpdateCache(f.directory, "invalid");
  assert.equal((await readdir(f.directory)).length, 4);
});

test("macOS 只保留当前 DMG 基线和未来更新", async (t) => {
  const f = await fixture(t);
  for (const version of ["3.25.1", "3.25.2", "3.25.3"]) await f.add(`mac-${version}`);
  await cleanupInstalledUpdateCache(f.directory, "3.25.2", "mac");
  assert.deepEqual((await readdir(f.directory)).sort(), ["mac-3.25.2", "mac-3.25.3"]);
});

test("缺失缓存和目录链接不扩大删除范围", async (t) => {
  const f = await fixture(t);
  await cleanupInstalledUpdateCache(f.directory, "3.19.9");
  const outside = join(f.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep"), "preserved");
  await mkdir(f.directory);
  await symlink(
    outside,
    join(f.directory, "mac-1.0.0"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await cleanupInstalledUpdateCache(f.directory, "3.19.9");
  const rootLink = join(f.root, "linked-updates");
  await symlink(outside, rootLink, process.platform === "win32" ? "junction" : "dir");
  await cleanupInstalledUpdateCache(rootLink, "3.19.9");
  assert.equal(await readFile(join(outside, "keep"), "utf8"), "preserved");
  assert.deepEqual(await readdir(f.directory), ["mac-1.0.0"]);
});

test("从三平台安装包文件名准确提取 SemVer，不把平台后缀误判为 prerelease", () => {
  assert.equal(extractInstallerVersionFromFileName("LCode-5.4.0-win-x64.exe"), "5.4.0");
  assert.equal(
    extractInstallerVersionFromFileName("LCode-5.4.0-preview.12-win-arm64_TEST.exe"),
    "5.4.0-preview.12",
  );
  assert.equal(
    extractInstallerVersionFromFileName("LCode Preview-5.4.0-preview.1-linux-x64.pkg.tar.zst"),
    "5.4.0-preview.1",
  );
  assert.equal(extractInstallerVersionFromFileName("LCode-5.4.0-linux-arm64.AppImage"), "5.4.0");
  assert.equal(extractInstallerVersionFromFileName("lcode_5.4.0_amd64.deb"), "5.4.0");
  assert.equal(extractInstallerVersionFromFileName("lcode-5.4.0-1.x86_64.rpm"), "5.4.0-1");
  assert.equal(extractInstallerVersionFromFileName("LCode-5.4.0-mac-arm64.zip"), "5.4.0");
  assert.equal(extractInstallerVersionFromFileName("LCode Setup 3.19.9.exe"), "3.19.9");
  assert.equal(extractInstallerVersionFromFileName("package-3.19.9.7z"), "3.19.9");
  assert.equal(
    extractInstallerVersionFromFileName("package-3.19.9-preview.1.nsis.7z"),
    "3.19.9-preview.1",
  );
  assert.equal(extractInstallerVersionFromFileName("ZCode-3.10.2-win-x64.exe"), "3.10.2");
  assert.equal(extractInstallerVersionFromFileName("LCode-invalid-win-x64.exe"), null);
  assert.equal(extractInstallerVersionFromFileName("LCode-5.4.0-preview.01-win-x64.exe"), null);
  assert.equal(extractInstallerVersionFromFileName("installer.exe"), null);
  assert.equal(extractInstallerVersionFromFileName("notes-1.0.0.txt"), null);
});

test("按 app-update.yml 与平台缓存根定位 *-updater，拒绝缺失、非 -updater 与路径穿越", async (t) => {
  const f = await fixture(t);
  const configPath = join(f.root, "app-update.yml");
  await writeFile(configPath, "provider: generic\nupdaterCacheDirName: '@lcodedesktop-updater'\n");

  assert.equal(
    resolveElectronUpdaterConfigPath({
      configuredPath: configPath,
      isPackaged: true,
      resourcesPath: f.root,
    }),
    configPath,
  );
  assert.equal(
    resolveElectronUpdaterConfigPath({ isPackaged: true, resourcesPath: f.root }),
    join(f.root, "app-update.yml"),
  );
  assert.equal(
    resolveElectronUpdaterConfigPath({ isPackaged: false, appPath: f.root }),
    join(f.root, "dev-app-update.yml"),
  );
  assert.equal(resolveElectronUpdaterConfigPath({ isPackaged: true }), null);

  assert.equal(
    await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: configPath,
      platform: "win32",
      env: { LOCALAPPDATA: join(f.root, "local") },
      homeDir: f.root,
    }),
    resolve(f.root, "local", "@lcodedesktop-updater"),
  );
  assert.equal(
    await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: configPath,
      platform: "win32",
      env: {},
      homeDir: f.root,
    }),
    resolve(f.root, "AppData", "Local", "@lcodedesktop-updater"),
  );
  assert.equal(
    await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: configPath,
      platform: "darwin",
      env: {},
      homeDir: f.root,
    }),
    resolve(f.root, "Library", "Caches", "@lcodedesktop-updater"),
  );
  assert.equal(
    await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: configPath,
      platform: "linux",
      env: { XDG_CACHE_HOME: join(f.root, "xdg-cache") },
      homeDir: f.root,
    }),
    resolve(f.root, "xdg-cache", "@lcodedesktop-updater"),
  );
  assert.equal(
    await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: configPath,
      platform: "linux",
      env: {},
      homeDir: f.root,
    }),
    resolve(f.root, ".cache", "@lcodedesktop-updater"),
  );
  assert.equal(
    await resolveElectronUpdaterCacheDir({
      appUpdateConfigPath: join(f.root, "missing.yml"),
      platform: "win32",
      homeDir: f.root,
    }),
    null,
  );

  for (const invalidConfig of [
    "provider: generic\n",
    "updaterCacheDirName: LCode\n",
    "updaterCacheDirName: ../escape-updater\n",
    "updaterCacheDirName: nested/foo-updater\n",
    "updaterCacheDirName: nested\\foo-updater\n",
  ]) {
    await writeFile(configPath, invalidConfig);
    assert.equal(
      await resolveElectronUpdaterCacheDir({
        appUpdateConfigPath: configPath,
        platform: "win32",
        env: { LOCALAPPDATA: join(f.root, "local") },
        homeDir: f.root,
      }),
      null,
      invalidConfig,
    );
  }
});

test("Windows 成功更新后清空 *-updater/pending 残留并保留顶层差量基线，幂等且保留未知项", async (t) => {
  const f = await fixture(t);
  const updaterDir = join(f.root, "@lcodedesktop-updater");
  const pendingDir = join(updaterDir, "pending");
  await mkdir(join(pendingDir, "custom-dir"), { recursive: true });
  const baselineBytes = Buffer.from("current-baseline");
  await writeFile(join(updaterDir, "installer.exe"), baselineBytes);
  await writeFile(
    join(updaterDir, "current.blockmap"),
    makeGzipBlockMap([baselineBytes.byteLength]),
  );
  await writeFile(join(updaterDir, "keep-root.txt"), "user-file");
  await writeFile(join(pendingDir, "LCode-5.4.0-win-x64.exe"), "installed");
  await writeFile(join(pendingDir, "LCode-5.3.0-win-x64.exe"), "older");
  await writeFile(join(pendingDir, "package-5.3.0.7z"), "old-web-package");
  await writeFile(join(pendingDir, "temp-LCode-5.5.0-win-x64.exe"), "interrupted");
  await writeFile(join(pendingDir, "0-temp-LCode-5.4.0-win-x64.exe"), "interrupted-retry");
  await writeFile(join(pendingDir, "current.blockmap"), "pending-blockmap");
  await writeFile(join(pendingDir, "keep.txt"), "keep");
  await writeFile(
    join(pendingDir, "update-info.json"),
    JSON.stringify({ fileName: "LCode-5.4.0-win-x64.exe", sha512: "abc" }),
  );

  await cleanupElectronUpdaterCache(updaterDir, "5.4.0", "win32");
  assert.deepEqual((await readdir(updaterDir)).sort(), [
    "current.blockmap",
    "installer.exe",
    "keep-root.txt",
    "pending",
  ]);
  assert.deepEqual((await readdir(pendingDir)).sort(), ["custom-dir", "keep.txt"]);

  await cleanupElectronUpdaterCache(updaterDir, "5.4.0", "win32");
  assert.deepEqual((await readdir(pendingDir)).sort(), ["custom-dir", "keep.txt"]);
});

test("*-updater/pending 保留未安装的未来版本并清理更旧安装包与临时文件", async (t) => {
  const f = await fixture(t);
  const updaterDir = join(f.root, "@lcodedesktop-updater");
  const pendingDir = join(updaterDir, "pending");
  await mkdir(pendingDir, { recursive: true });
  await writeFile(join(pendingDir, "LCode-3.20.0-win-x64.exe"), "future-stable");
  await writeFile(join(pendingDir, "LCode-3.20.0-preview.2-win-x64.exe"), "current-preview");
  await writeFile(join(pendingDir, "LCode-3.20.0-preview.1-win-x64.exe"), "older-preview");
  await writeFile(join(pendingDir, "temp-LCode-3.20.0-win-x64.exe"), "partial");
  await writeFile(join(pendingDir, "current.blockmap"), "future-blockmap");
  await writeFile(
    join(pendingDir, "update-info.json"),
    JSON.stringify({ fileName: "LCode-3.20.0-win-x64.exe", sha512: "future" }),
  );

  await cleanupElectronUpdaterCache(updaterDir, "3.20.0-preview.2", "win32");
  assert.deepEqual((await readdir(pendingDir)).sort(), [
    "LCode-3.20.0-win-x64.exe",
    "current.blockmap",
    "update-info.json",
  ]);

  await cleanupElectronUpdaterCache(updaterDir, "3.20.0", "win32");
  assert.deepEqual(await readdir(pendingDir), []);
});

test("Linux 与 macOS 回收 *-updater/pending 及不再使用的顶层旧基线缓存", async (t) => {
  const f = await fixture(t);

  const linuxDir = join(f.root, "linux-updater");
  const linuxPending = join(linuxDir, "pending");
  await mkdir(linuxPending, { recursive: true });
  await writeFile(join(linuxDir, "current.blockmap"), "unused-linux-blockmap");
  await writeFile(join(linuxPending, "LCode-5.4.0-linux-x64.deb"), "deb");
  await writeFile(join(linuxPending, "LCode-5.3.0-linux-x64.rpm"), "rpm");
  await writeFile(join(linuxPending, "LCode-5.3.0-linux-x64.pkg.tar.zst"), "pacman");
  await writeFile(join(linuxPending, "temp-LCode-5.5.0-linux-x64.AppImage"), "partial");
  await writeFile(join(linuxPending, "current.blockmap"), "pending-blockmap");
  await writeFile(
    join(linuxPending, "update-info.json"),
    JSON.stringify({ fileName: "LCode-5.4.0-linux-x64.AppImage", sha512: "moved-away" }),
  );
  await cleanupElectronUpdaterCache(linuxDir, "5.4.0", "linux");
  assert.deepEqual(await readdir(linuxDir), ["pending"]);
  assert.deepEqual(await readdir(linuxPending), []);

  const macDir = join(f.root, "mac-updater");
  const macPending = join(macDir, "pending");
  await mkdir(macPending, { recursive: true });
  await writeFile(join(macDir, "update.zip"), "legacy-squirrel-zip");
  await writeFile(join(macDir, "current.blockmap"), "legacy-blockmap");
  await writeFile(join(macDir, "keep.txt"), "keep");
  await writeFile(join(macPending, "LCode-5.4.0-mac-arm64.zip"), "legacy-pending-zip");
  await writeFile(join(macPending, "current.blockmap"), "legacy-pending-blockmap");
  await writeFile(
    join(macPending, "update-info.json"),
    JSON.stringify({ fileName: "LCode-5.4.0-mac-arm64.zip", sha512: "zip" }),
  );
  await cleanupElectronUpdaterCache(macDir, "5.4.0", "darwin");
  assert.deepEqual((await readdir(macDir)).sort(), ["keep.txt", "pending"]);
  assert.deepEqual(await readdir(macPending), []);
});

test("损坏、越界与指向 temp 的 update-info.json 安全清理；无版本待安装包保守保留", async (t) => {
  const f = await fixture(t);
  const updaterDir = join(f.root, "edge-updater");
  const pendingDir = join(updaterDir, "pending");
  await mkdir(pendingDir, { recursive: true });
  await writeFile(join(updaterDir, "installer.exe"), "baseline");

  await writeFile(join(pendingDir, "update-info.json"), "{broken-json");
  await writeFile(join(pendingDir, "current.blockmap"), "orphan");
  await cleanupElectronUpdaterCache(updaterDir, "5.4.0", "win32");
  assert.deepEqual(await readdir(pendingDir), []);

  await writeFile(
    join(pendingDir, "update-info.json"),
    JSON.stringify({ fileName: "../installer.exe", sha512: "escape" }),
  );
  await writeFile(join(pendingDir, "current.blockmap"), "orphan");
  await cleanupElectronUpdaterCache(updaterDir, "5.4.0", "win32");
  assert.deepEqual(await readdir(pendingDir), []);
  assert.equal(await readFile(join(updaterDir, "installer.exe"), "utf8"), "baseline");

  await writeFile(join(pendingDir, "temp-LCode-9.0.0-win-x64.exe"), "partial");
  await writeFile(
    join(pendingDir, "update-info.json"),
    JSON.stringify({ fileName: "temp-LCode-9.0.0-win-x64.exe", sha512: "temp" }),
  );
  await cleanupElectronUpdaterCache(updaterDir, "5.4.0", "win32");
  assert.deepEqual(await readdir(pendingDir), []);

  await writeFile(join(pendingDir, "custom-setup.exe"), "unversioned");
  await writeFile(
    join(pendingDir, "update-info.json"),
    JSON.stringify({ fileName: "custom-setup.exe", sha512: "custom" }),
  );
  await cleanupElectronUpdaterCache(updaterDir, "5.4.0", "win32");
  assert.deepEqual((await readdir(pendingDir)).sort(), ["custom-setup.exe", "update-info.json"]);

  await cleanupElectronUpdaterCache(updaterDir, "invalid", "win32");
  assert.deepEqual((await readdir(pendingDir)).sort(), ["custom-setup.exe", "update-info.json"]);
});

test("*-updater 缺失与目录链接不越界删除，启动编排隔离两侧错误", async (t) => {
  const f = await fixture(t);
  await cleanupElectronUpdaterCache(join(f.root, "missing-updater"), "5.4.0", "win32");

  const outside = join(f.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "LCode-1.0.0-win-x64.exe"), "outside-installer");
  await writeFile(join(outside, "keep"), "preserved");

  const linkedRoot = join(f.root, "linked-updater");
  await symlink(outside, linkedRoot, process.platform === "win32" ? "junction" : "dir");
  await cleanupElectronUpdaterCache(linkedRoot, "5.4.0", "win32");

  const updaterWithLinkedPending = join(f.root, "pending-link-updater");
  await mkdir(updaterWithLinkedPending);
  await symlink(
    outside,
    join(updaterWithLinkedPending, "pending"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await cleanupElectronUpdaterCache(updaterWithLinkedPending, "5.4.0", "win32");

  assert.equal(
    await readFile(join(outside, "LCode-1.0.0-win-x64.exe"), "utf8"),
    "outside-installer",
  );
  assert.equal(await readFile(join(outside, "keep"), "utf8"), "preserved");

  // updates 与 electron-updater 两处清理错误互相隔离，不阻断另一侧回收。
  const badConfig = join(f.root, "bad-app-update.yml");
  await writeFile(badConfig, "updaterCacheDirName: [unterminated\n");
  await f.add("win-5.3.0");
  const errors: Array<{ scope: string; error: unknown }> = [];
  await cleanupStartupUpdateCaches({
    userDataUpdatesDir: f.directory,
    configuredUpdateConfigPath: badConfig,
    isPackaged: true,
    installedVersion: "5.4.0",
    platform: "win32",
    onError: (scope, error) => errors.push({ scope, error }),
  });
  assert.deepEqual(await readdir(f.directory), []);
  assert.deepEqual(
    errors.map(({ scope }) => scope),
    ["electron-updater"],
  );
});

test("Windows 手动覆盖安装后顶层 current.blockmap 尺寸失配或损坏时自动剔除，保留新 installer.exe 基线", async (t) => {
  const f = await fixture(t);
  const updaterDir = join(f.root, "win-manual-overwrite-updater");
  await mkdir(updaterDir, { recursive: true });

  // 模拟手动覆盖安装了新版 installer.exe(32 字节)，而 current.blockmap 仍停留在旧版(16 字节)
  await writeFile(join(updaterDir, "installer.exe"), Buffer.alloc(32, 0x7a));
  await writeFile(join(updaterDir, "current.blockmap"), makeGzipBlockMap([10, 6]));

  await cleanupElectronUpdaterCache(updaterDir, "6.6.9", "win32");
  assert.deepEqual(await readdir(updaterDir), ["installer.exe"]);

  // 尺寸严格一致时完整保留，且返回存在可用基线 true
  await writeFile(join(updaterDir, "current.blockmap"), makeGzipBlockMap([12, 20]));
  assert.equal(await reconcileWindowsDifferentialBaseline(updaterDir), true);
  assert.deepEqual((await readdir(updaterDir)).sort(), ["current.blockmap", "installer.exe"]);

  // 缺失 installer.exe 时剔除孤儿 current.blockmap 并返回 false（禁止无基线发起无效 blockmap 请求）
  await rm(join(updaterDir, "installer.exe"), { force: true });
  assert.equal(await reconcileWindowsDifferentialBaseline(updaterDir), false);
  assert.deepEqual(await readdir(updaterDir), []);
});
