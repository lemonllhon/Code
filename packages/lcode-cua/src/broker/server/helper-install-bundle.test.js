import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import {
  createCuaHelperInstaller,
  resolveHelperPermissionSubjectIdentity,
} from "../broker-server.js";
import { HELPER_APP_NAME, HELPER_BUNDLE_ID } from "../../contracts/broker-helper-constants.js";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cua install bundle "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "bundled", HELPER_APP_NAME);
  const installRoot = join(root, "installed");
  const target = join(installRoot, HELPER_APP_NAME);
  await mkdir(join(source, "Contents", "MacOS"), { recursive: true });
  await writeFile(join(source, "Contents", "MacOS", "helper"), "fixture");
  const build = (path, buildVersion, version = "1.0.0") =>
    writeFile(
      join(path, "Contents", "Info.plist"),
      JSON.stringify({
        CFBundleExecutable: "helper",
        CFBundleIdentifier: HELPER_BUNDLE_ID,
        CFBundleDisplayName: "Computer Use",
        CFBundleShortVersionString: version,
        CFBundleVersion: buildVersion,
      }),
    );
  const readBuild = async (path) =>
    JSON.parse(await readFile(join(path, "Contents", "Info.plist"), "utf8")).CFBundleVersion;
  await build(source, "1");
  const verified = [];
  const copies = [];
  let failCopy = false;
  let failFinal = false;
  const installerFor = (bundledAppPath) =>
    createCuaHelperInstaller({
      platform: "darwin",
      arch: "x64",
      env: { LCODE_RUNTIME_ENV: "production" },
      bundledAppPath,
      installRoot,
      dependencies: {
        // 保留真实目录/后缀/越界校验，避免 mock 掩盖临时包不再是 .app 的安装缺陷。
        resolveIdentity: async (path) => {
          verified.push(path);
          if (failFinal && path === target) throw new Error("final verification rejected");
          return resolveHelperPermissionSubjectIdentity(path, {
            platform: "darwin",
            readPlistValue: async (plist, key) => JSON.parse(await readFile(plist, "utf8"))[key],
          });
        },
        readExecutableArchs: async () => ["x86_64"],
        copyBundle: async (from, to) => {
          copies.push(from);
          await cp(from, to, { recursive: true });
          if (failCopy) throw new Error("copy interrupted");
        },
      },
    });
  return {
    installer: installerFor(source),
    installerFor,
    root,
    source,
    target,
    installRoot,
    verified,
    build,
    readBuild,
    copies,
    failCopy: () => {
      failCopy = true;
    },
    failFinal: (fail = true) => {
      failFinal = fail;
    },
  };
}

test("real bundle identity accepts staged first install, reuse and upgrade", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.installer.ensureInstalled(), f.target);
  assert.ok(f.verified.every((path) => basename(path).endsWith(".app")));
  assert.deepEqual(await readdir(f.installRoot), [HELPER_APP_NAME]);
  const count = f.verified.length;
  assert.equal(await f.installer.ensureInstalled(), f.target);
  assert.equal(f.verified.length - count, 2);
  await f.build(f.source, "2");
  await f.installer.ensureInstalled();
  assert.equal(await f.readBuild(f.target), "2");
  assert.deepEqual(await readdir(f.installRoot), [HELPER_APP_NAME]);
});

test("desktop releases retain the installed independent Helper and upgrade only a new Helper build", async (t) => {
  const f = await fixture(t);
  const binary = (path) => join(path, "Contents", "MacOS", "helper");
  const installedId = async () => (await stat(binary(f.target), { bigint: true })).ino;
  await f.build(f.source, "71.42.15", "5.2.5");
  await f.installer.ensureInstalled();

  const first = join(f.root, "desktop-A", HELPER_APP_NAME);
  const second = join(f.root, "desktop-B", HELPER_APP_NAME);
  await cp(f.source, first, { recursive: true });
  await f.build(first, "11.22.33", "1.0.0");
  await writeFile(binary(first), "independent Helper 1.0.0");
  await cp(first, second, { recursive: true });

  await f.installerFor(first).ensureInstalled();
  const originalFileId = await installedId();
  const nextDesktop = f.installerFor(second);
  await nextDesktop.ensureInstalled();
  assert.deepEqual(f.copies, [f.source, first]);
  assert.equal(await installedId(), originalFileId);

  await f.build(second, "22.33.44", "1.0.1");
  await writeFile(binary(second), "independent Helper 1.0.1");
  f.failFinal();
  await assert.rejects(nextDesktop.ensureInstalled(), /final verification rejected/);
  assert.equal(await installedId(), originalFileId);
  assert.equal(await readFile(binary(f.target), "utf8"), "independent Helper 1.0.0");
  f.failFinal(false);
  await nextDesktop.ensureInstalled();
  assert.equal(await f.readBuild(f.target), "22.33.44");
  assert.equal(await readFile(binary(f.target), "utf8"), "independent Helper 1.0.1");
  await f.installerFor(second).ensureInstalled();
  assert.deepEqual(f.copies, [f.source, first, second, second]);
  assert.deepEqual(await readdir(f.installRoot), [HELPER_APP_NAME]);
});

test("failed final verification restores previous bundle and removes staging root", async (t) => {
  const f = await fixture(t);
  await f.installer.ensureInstalled();
  await f.build(f.source, "2");
  f.failFinal();
  await assert.rejects(f.installer.ensureInstalled(), /final verification rejected/);
  assert.equal(await f.readBuild(f.target), "1");
  assert.deepEqual(await readdir(f.installRoot), [HELPER_APP_NAME]);
});

test("interrupted copy removes its private staging root without creating an installed bundle", async (t) => {
  const f = await fixture(t);
  f.failCopy();
  await assert.rejects(f.installer.ensureInstalled(), /copy interrupted/);
  assert.deepEqual(await readdir(f.installRoot), []);
});
