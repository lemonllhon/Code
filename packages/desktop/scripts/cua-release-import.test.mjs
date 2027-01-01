import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import yazl from "yazl";
import {
  createCuaReleaseChecks,
  createMacCuaBuildVersion,
  importCuaReleaseForTarget,
  importMacCuaReleaseArchive,
  importNodeCuaReleaseArchive,
  MAC_CUA_HELPER_APP_NAME,
  MAC_CUA_HELPER_BUNDLE_ID,
  MAC_CUA_SIGN_IGNORE,
  verifyEmbeddedCuaRelease,
} from "./cua-release-import.mjs";
import { resolveCuaReleaseArchiveForPackaging } from "./cua-release-local-resolver.mjs";
import {
  helperArchiveName,
  readPinnedCuaHelperReleaseConfig,
} from "../../../scripts/cua-helper-release-registry.mjs";
import "./cua-host-env.test.mjs";

const workspaceRoot = resolve(import.meta.dirname, "../../..");
const { version: pinnedVersion } = await readPinnedCuaHelperReleaseConfig(workspaceRoot);

test("final build check runs without afterSign and rejects changes after signing", async (t) => {
  const { default: config } = await import("../electron-builder.config.js");
  assert.equal(typeof config.afterAllArtifactBuild, "function");
  await assert.rejects(config.afterAllArtifactBuild(), /Missing imported/u);
  const root = await mkdtemp(join(tmpdir(), "lcode-cua-checks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { platform: "linux", arch: "x64", version: pinnedVersion };
  const zip = await createNodeReleaseZipFixture(root, target);
  for (const signed of [false, true]) {
    const resources = join(root, signed ? "signed" : "unsigned");
    const release = await importNodeCuaReleaseArchive({
      ...target,
      ...zip,
      resourcesDir: resources,
    });
    const checks = createCuaReleaseChecks();
    checks.record(resources, release);
    if (signed) await checks.afterSign(resources);
    await writeFile(join(release.runtimePath, "helper-entry.js"), "changed");
    await assert.rejects(checks.afterAllArtifactBuild(), /changed/u);
  }
  const release = await importNodeCuaReleaseArchive({ ...target, ...zip, resourcesDir: root });
  const checks = createCuaReleaseChecks();
  checks.record(root, release);
  await checks.afterAllArtifactBuild();
  await assert.rejects(checks.afterAllArtifactBuild(), /Missing imported/u);
});

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function createWindowsPeFixture(arch) {
  const bytes = Buffer.alloc(128);
  bytes[0] = 0x4d;
  bytes[1] = 0x5a;
  bytes.writeUInt32LE(64, 0x3c);
  bytes[64] = 0x50;
  bytes[65] = 0x45;
  bytes.writeUInt16LE(arch === "arm64" ? 0xaa64 : 0x8664, 68);
  return bytes;
}

function createLinuxElfFixture(arch, glibc = "GLIBC_2.28") {
  const header = Buffer.alloc(64);
  header[0] = 0x7f;
  header[1] = 0x45;
  header[2] = 0x4c;
  header[3] = 0x46;
  header[4] = 2;
  header[5] = 1;
  header[16] = 3;
  header.writeUInt16LE(arch === "arm64" ? 183 : 62, 18);
  return Buffer.concat([header, Buffer.from(`\0${glibc}\0`, "latin1")]);
}

async function createNodeReleaseZipFixture(
  root,
  { platform, arch, version = pinnedVersion, nativeBytes },
) {
  const srcDir = join(root, `src-${platform}-${arch}-${Math.random().toString(16).slice(2)}`);
  const nativePkg =
    platform === "win32"
      ? `@crowecawcaw/xa11y-win32-${arch}-msvc`
      : `@crowecawcaw/xa11y-linux-${arch}-gnu`;
  const nativeBin =
    platform === "win32" ? `xa11y.win32-${arch}-msvc.node` : `xa11y.linux-${arch}-gnu.node`;
  const entries = new Map([
    ["helper-entry.js", Buffer.from("export const ok = true;\n")],
    ["package.json", Buffer.from(JSON.stringify({ name: "@lcode/lcode-cua", version }) + "\n")],
    ["xa11y-native-loader.js", Buffer.from("export default async () => ({});\n")],
    [
      "node_modules/@crowecawcaw/xa11y/package.json",
      Buffer.from('{"name":"@crowecawcaw/xa11y","version":"0.15.0","main":"index.js"}\n'),
    ],
    ["node_modules/@crowecawcaw/xa11y/index.js", Buffer.from("module.exports = {};\n")],
    [
      `node_modules/${nativePkg}/package.json`,
      Buffer.from(JSON.stringify({ name: nativePkg, version: "0.15.0", main: nativeBin })),
    ],
    [
      `node_modules/${nativePkg}/${nativeBin}`,
      nativeBytes ??
        (platform === "win32" ? createWindowsPeFixture(arch) : createLinuxElfFixture(arch)),
    ],
  ]);

  const files = [...entries.entries()]
    .map(([path, bytes]) => ({ path, sha256: sha256(bytes) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifestBytes = Buffer.from(
    JSON.stringify(
      {
        schemaVersion: 1,
        packageName: "@lcode/lcode-cua",
        packageVersion: version,
        helperVersion: version,
        sourceId: "c".repeat(64),
        platform,
        arch,
        entry: "helper-entry.js",
        addon: "xa11y-native-loader.js",
        files,
      },
      null,
      2,
    ) + "\n",
  );
  entries.set("runtime-manifest.json", manifestBytes);

  const zipfile = new yazl.ZipFile();
  for (const [relativePath, bytes] of [...entries.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const diskPath = join(srcDir, ...relativePath.split("/"));
    await mkdir(dirname(diskPath), { recursive: true });
    await writeFile(diskPath, bytes);
    zipfile.addFile(diskPath, relativePath);
  }
  zipfile.end();
  const archivePath = join(srcDir, `LCode-Computer-Use-${version}-${platform}-${arch}.zip`);
  await pipeline(zipfile.outputStream, createWriteStream(archivePath));
  return {
    archive: archivePath,
    sha256: sha256(await readFile(archivePath)),
  };
}

test("imports verified macOS Helper archive and detects post-import outer signing mutations", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-mac-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceId = "a".repeat(64);
  // 固定跨分支向量：SHA-256("a"*64) 前 3 个 uint16BE 按 ((x % 65535) + 1) 映射为 "65505.21759.31457"
  // 锁定字面量防止测试夹具自调用 createMacCuaBuildVersion 掩盖与 cua-helper 分支的公式偏差。
  const expectedPinnedBuildVersion = "65505.21759.31457";
  assert.equal(createMacCuaBuildVersion(sourceId), expectedPinnedBuildVersion);

  const archive = join(root, "darwin.zip");
  await writeFile(archive, "darwin-release");
  const release = await importMacCuaReleaseArchive({
    archive,
    sha256: sha256("darwin-release"),
    version: pinnedVersion,
    arch: "arm64",
    resourcesDir: join(root, "Contents/Resources"),
    verifySignature: async () => {},
    extract: async (_zip, destination) => {
      const app = join(destination, MAC_CUA_HELPER_APP_NAME);
      await mkdir(join(app, "Contents/Resources"), { recursive: true });
      await mkdir(join(app, "Contents/MacOS"), { recursive: true });
      await writeFile(join(app, "Contents/Info.plist"), "plist");
      await writeFile(join(app, "Contents/MacOS/LCode Computer Use"), "sea-binary");
      await chmod(join(app, "Contents/MacOS/LCode Computer Use"), 0o755);
      await writeFile(
        join(app, "Contents/Resources/runtime-manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          bundleId: MAC_CUA_HELPER_BUNDLE_ID,
          platform: "darwin",
          arch: "arm64",
          appVersion: pinnedVersion,
          sourceId,
          buildVersion: expectedPinnedBuildVersion,
        }),
      );
    },
  });
  await verifyEmbeddedCuaRelease(release);
  const checks = createCuaReleaseChecks();
  checks.record(join(root, "Contents/Resources"), release);
  await checks.afterSign(join(root, "Contents/Resources"));
  assert.ok(new RegExp(MAC_CUA_SIGN_IGNORE).test(release.appPath));
  await writeFile(join(release.appPath, "Contents/MacOS/LCode Computer Use"), "mutated");
  await assert.rejects(verifyEmbeddedCuaRelease(release), /changed/u);
  await assert.rejects(checks.afterAllArtifactBuild(), /changed/u);
});

test("imports verified Windows and Linux Helper archives and rejects ABI, hash or zip-slip violations", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-node-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  async function importFixture(platform, arch, dir, nativeBytes) {
    const zip = await createNodeReleaseZipFixture(root, { platform, arch, nativeBytes });
    return importNodeCuaReleaseArchive({
      ...zip,
      platform,
      arch,
      version: pinnedVersion,
      resourcesDir: join(root, dir),
    });
  }

  const winRelease = await importFixture("win32", "x64", "win-resources");
  await verifyEmbeddedCuaRelease(winRelease);
  assert.ok((await readdir(winRelease.runtimePath)).includes("runtime-manifest.json"));

  const linuxRelease = await importFixture("linux", "arm64", "linux-resources");
  await verifyEmbeddedCuaRelease(linuxRelease);
  await writeFile(join(linuxRelease.runtimePath, "helper-entry.js"), "tampered\n");
  await assert.rejects(verifyEmbeddedCuaRelease(linuxRelease), /changed/u);
  await assert.rejects(
    importFixture("linux", "x64", "bad-glibc", createLinuxElfFixture("x64", "GLIBC_2.35")),
    /GLIBC_2\.28/u,
  );
  await assert.rejects(
    importFixture("win32", "x64", "bad-pe", createWindowsPeFixture("arm64")),
    /PE architecture/u,
  );
});

async function windowsImportFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-cua-rename-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { platform: "win32", arch: "x64", version: pinnedVersion };
  const zip = await createNodeReleaseZipFixture(root, target);
  return { ...zip, ...target, resourcesDir: join(root, "resources") };
}

test("Windows retries the same verified Helper directory after transient locks", async (t) => {
  const input = await windowsImportFixture(t);
  const moves = [];
  const delays = [];
  const errors = ["EPERM", "EBUSY", "EACCES"];
  const release = await importNodeCuaReleaseArchive({
    ...input,
    hostPlatform: "win32",
    wait: async (ms) => delays.push(ms),
    renameDirectory: async (from, to) => {
      moves.push([from, to]);
      const code = errors.shift();
      if (code) throw Object.assign(new Error(code), { code });
      await rename(from, to);
    },
  });
  assert.deepEqual(delays, [50, 100, 200]);
  assert.deepEqual(moves, Array(4).fill([moves[0][0], release.runtimePath]));
  await verifyEmbeddedCuaRelease(release);
  assert.deepEqual(await readdir(join(input.resourcesDir, "tools")), ["cua-helper"]);
});

test("Helper rename retries are bounded and limited to Windows host lock errors", async (t) => {
  const input = await windowsImportFixture(t);
  for (const [hostPlatform, code, expected] of [
    ["win32", "EPERM", [50, 100, 200, 400, 800]],
    ["win32", "EEXIST", []],
    ["win32", "ENOENT", []],
    ["linux", "EPERM", []],
  ]) {
    let lastError;
    let attempts = 0;
    const delays = [];
    await assert.rejects(
      importNodeCuaReleaseArchive({
        ...input,
        hostPlatform,
        wait: async (ms) => delays.push(ms),
        renameDirectory: async () => {
          attempts++;
          lastError = Object.assign(new Error(code), { code });
          throw lastError;
        },
      }),
      (error) => error === lastError,
    );
    assert.equal(attempts, expected.length + 1);
    assert.deepEqual(delays, expected);
    assert.deepEqual(await readdir(join(input.resourcesDir, "tools")), []);
  }
});

test("a new Helper destination appearing during backoff is not removed", async (t) => {
  const input = await windowsImportFixture(t);
  const target = join(input.resourcesDir, "tools", "cua-helper");
  const marker = join(target, "other-build");
  let attempts = 0;
  await assert.rejects(
    importNodeCuaReleaseArchive({
      ...input,
      hostPlatform: "win32",
      wait: async () => {
        await mkdir(target);
        await writeFile(marker, "intact");
      },
      renameDirectory: async (from, to) => {
        if (++attempts === 1) throw Object.assign(new Error("locked"), { code: "EPERM" });
        await rename(from, to);
      },
    }),
    { code: "EPERM" },
  );
  assert.equal(attempts, 1);
  assert.equal(await readFile(marker, "utf8"), "intact");
});

test(
  "Windows cleanup errors only fail the import when there is no earlier error",
  { skip: process.platform !== "win32" },
  async (t) => {
    const input = await windowsImportFixture(t);
    const warn = t.mock.method(console, "warn", () => {});
    const originalCwd = process.cwd();
    const locked = Object.assign(new Error("rename failed"), { code: "EPERM" });
    for (const failRename of [true, false]) {
      try {
        await assert.rejects(
          importNodeCuaReleaseArchive({
            ...input,
            wait: async () => {},
            renameDirectory: async (from, to) => {
              // Windows 不允许删除进程当前目录，但不妨碍移出其子目录。
              process.chdir(dirname(from));
              if (failRename) throw locked;
              await rename(from, to);
            },
          }),
          (error) => (failRename ? error === locked : error.syscall === "rmdir"),
        );
      } finally {
        process.chdir(originalCwd);
      }
    }
    assert.equal(warn.mock.callCount(), 1);
  },
);

test("desktop packaging rejects an older Helper even with its correct archive hash", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-helper-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const targetPlatform = { os: "win32", arch: "x64", key: "win32-x64" };
  async function embed(version) {
    const zip = await createNodeReleaseZipFixture(root, {
      platform: targetPlatform.os,
      arch: targetPlatform.arch,
      version,
    });
    return importCuaReleaseForTarget({
      workspaceRoot,
      targetPlatform,
      resourcesDir: join(root, "resources"),
      env: {
        GITHUB_ACTIONS: "true",
        LCODE_CUA_HELPER_ARCHIVE: zip.archive,
        LCODE_CUA_HELPER_SHA256: zip.sha256,
      },
    });
  }
  await assert.rejects(embed("1.0.7"), /runtime-manifest\.json identity mismatch/u);
  // 确认升级后即使旧版摘要仍正确，也不会把缺少标签复核的 1.0.10 装回桌面端。
  await assert.rejects(embed("1.0.10"), /runtime-manifest\.json identity mismatch/u);
  // 即使摘要有效，1.0.11 也缺少后台控件派发前的复核。
  await assert.rejects(embed("1.0.11"), /runtime-manifest\.json identity mismatch/u);
  // 1.0.12 缺少 Windows 后台标签关闭能力，正确摘要不允许旧版通过。
  await assert.rejects(embed("1.0.12"), /runtime-manifest\.json identity mismatch/u);
  const release = await embed(pinnedVersion);
  await verifyEmbeddedCuaRelease(release);
  const manifest = JSON.parse(
    await readFile(join(release.runtimePath, "runtime-manifest.json"), "utf8"),
  );
  assert.equal(manifest.helperVersion, pinnedVersion);
});

test("packaging resolver fails closed in GitHub Actions CI and uses verified local cache offline", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-cua-resolver-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  await assert.rejects(
    resolveCuaReleaseArchiveForPackaging({
      workspaceRoot,
      version: pinnedVersion,
      platform: "win32",
      arch: "x64",
      env: { GITHUB_ACTIONS: "true" },
    }),
    /Missing LCODE_CUA_HELPER_ARCHIVE/u,
  );

  const cacheDir = join(root, ".lcode", "cache", "cua-helper", pinnedVersion, "win32-x64");
  await mkdir(cacheDir, { recursive: true });
  const cachedZip = join(cacheDir, helperArchiveName(pinnedVersion, "win32-x64"));
  await writeFile(cachedZip, "cached-zip-bytes");
  const expectedSha = sha256("cached-zip-bytes");
  await writeFile(`${cachedZip}.sha256`, `${expectedSha}\n`);

  const resolved = await resolveCuaReleaseArchiveForPackaging({
    workspaceRoot,
    version: pinnedVersion,
    platform: "win32",
    arch: "x64",
    env: { LCODE_HOME: join(root, ".lcode"), GITHUB_ACTIONS: "false" },
  });
  assert.equal(resolved.origin, "cache");
  assert.equal(resolved.archive, cachedZip);
  assert.equal(resolved.sha256, expectedSha);
});
