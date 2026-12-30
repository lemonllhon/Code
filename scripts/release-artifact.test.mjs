import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import yazl from "yazl";
import {
  createMacCuaBuildVersion,
  MAC_CUA_HELPER_APP_NAME,
  MAC_CUA_HELPER_BUNDLE_ID,
} from "./macos-helper-app.mjs";
import { createDeterministicNodeCuaZip } from "./node-release-archive.mjs";
import { stageCuaNodeRuntimeAssets } from "./node-runtime-assets.mjs";
import {
  importMacCuaReleaseArchive,
  importNodeCuaReleaseArchive,
  MAC_CUA_SIGN_IGNORE,
  verifyEmbeddedMacCuaRelease,
  verifyEmbeddedNodeCuaRelease,
} from "./release-artifact.mjs";

function createWindowsPeFixture(arch) {
  const bytes = Buffer.alloc(128);
  bytes[0] = 0x4d; // M
  bytes[1] = 0x5a; // Z
  bytes.writeUInt32LE(64, 0x3c);
  bytes[64] = 0x50; // P
  bytes[65] = 0x45; // E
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

async function writeFixtureFile(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

async function macFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-signed-helper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceId = "a".repeat(64);
  const version = "1.0.8";
  const archive = join(root, "release.zip");
  await writeFile(archive, "test release");
  const sha256 = createHash("sha256").update("test release").digest("hex");
  let extractions = 0;
  const extract = async (_zip, destination) => {
    extractions++;
    const app = join(destination, MAC_CUA_HELPER_APP_NAME);
    await mkdir(join(app, "Contents", "Resources"), { recursive: true });
    await mkdir(join(app, "Contents", "MacOS"));
    await writeFile(join(app, "Contents", "Info.plist"), "fixture plist");
    await writeFile(join(app, "Contents", "MacOS", "LCode Computer Use"), "signed executable");
    await chmod(join(app, "Contents", "MacOS", "LCode Computer Use"), 0o755);
    await writeFile(
      join(app, "Contents", "Resources", "runtime-manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        bundleId: MAC_CUA_HELPER_BUNDLE_ID,
        platform: "darwin",
        arch: "arm64",
        appVersion: version,
        sourceId,
        buildVersion: createMacCuaBuildVersion(sourceId),
      }),
    );
  };
  return {
    options: {
      archive,
      sha256,
      version,
      sourceId,
      arch: "arm64",
      extract,
      verifySignature: async () => {},
      resourcesDir: join(root, "app", "Contents", "Resources"),
    },
    extractions: () => extractions,
  };
}

test("imports a verified macOS Helper and detects changes made during outer signing", async (t) => {
  const { options } = await macFixture(t);
  const release = await importMacCuaReleaseArchive(options);
  await verifyEmbeddedMacCuaRelease(release);
  const binary = join(release.appPath, "Contents", "MacOS", "LCode Computer Use");
  await writeFile(binary, "outer signer changed bytes");
  await assert.rejects(verifyEmbeddedMacCuaRelease(release), /changed/u);
  assert.ok(new RegExp(MAC_CUA_SIGN_IGNORE).test(release.appPath));
});

test("rejects missing or incorrect macOS archive hash before extraction", async (t) => {
  const { options, extractions } = await macFixture(t);
  await assert.rejects(importMacCuaReleaseArchive({ ...options, archive: undefined }), /ARCHIVE/u);
  await assert.rejects(
    importMacCuaReleaseArchive({ ...options, sha256: "f".repeat(64) }),
    /sha256/i,
  );
  assert.equal(extractions(), 0);
});

test("builds, archives, imports and verifies Windows and Linux Helper ZIPs without electronVersion coupling", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-node-cua-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cuaRoot = resolve(root, "cua-src");
  const xa11yRoot = resolve(root, "xa11y");
  const winNativeRoot = resolve(root, "xa11y-win32-x64-msvc");
  const linuxNativeRoot = resolve(root, "xa11y-linux-arm64-gnu");

  await writeFixtureFile(
    resolve(cuaRoot, "package.json"),
    JSON.stringify({
      name: "@lcode/lcode-cua",
      version: "1.0.8",
      type: "module",
      lcodeCuaRuntime: {
        schema: 1,
        windows: { entry: "helper-entry.js", nativeAddon: "xa11y-native-loader.js" },
        linux: { entry: "helper-entry.js", nativeAddon: "xa11y-native-loader.js" },
      },
    }),
  );
  await writeFixtureFile(resolve(cuaRoot, "helper-entry.js"), "export const ok = true;\n");
  await writeFixtureFile(
    resolve(cuaRoot, "xa11y-native-loader.js"),
    "export const load = () => ({});\n",
  );
  await writeFixtureFile(
    resolve(xa11yRoot, "package.json"),
    JSON.stringify({ name: "@crowecawcaw/xa11y", version: "0.15.0", main: "index.js" }),
  );
  await writeFixtureFile(resolve(xa11yRoot, "index.js"), "module.exports = {};\n");
  await writeFixtureFile(
    resolve(winNativeRoot, "package.json"),
    JSON.stringify({
      name: "@crowecawcaw/xa11y-win32-x64-msvc",
      version: "0.15.0",
      main: "xa11y.win32-x64-msvc.node",
    }),
  );
  await writeFixtureFile(
    resolve(winNativeRoot, "xa11y.win32-x64-msvc.node"),
    createWindowsPeFixture("x64"),
  );
  await writeFixtureFile(
    resolve(linuxNativeRoot, "package.json"),
    JSON.stringify({
      name: "@crowecawcaw/xa11y-linux-arm64-gnu",
      version: "0.15.0",
      main: "xa11y.linux-arm64-gnu.node",
    }),
  );
  await writeFixtureFile(
    resolve(linuxNativeRoot, "xa11y.linux-arm64-gnu.node"),
    createLinuxElfFixture("arm64"),
  );

  const sourceId = "c".repeat(64);
  for (const [platform, arch] of [
    ["win32", "x64"],
    ["linux", "arm64"],
  ]) {
    const staged = await stageCuaNodeRuntimeAssets({
      electronPlatformName: platform,
      appOutDir: resolve(root, `stage-${platform}`),
      targetPlatform: { os: platform, arch, key: `${platform}-${arch}` },
      helperVersion: "1.0.8",
      sourceId,
      lcodeCuaRoot: cuaRoot,
      verifyWindowsPe: platform === "win32",
      dependencyPackageRoots: {
        koffi: resolve(import.meta.dirname, "../node_modules/koffi"),
        "@crowecawcaw/xa11y": xa11yRoot,
        "@crowecawcaw/xa11y-win32-x64-msvc": winNativeRoot,
        "@crowecawcaw/xa11y-linux-arm64-gnu": linuxNativeRoot,
      },
    });
    assert.equal(staged.manifest.helperVersion, "1.0.8");
    assert.equal(staged.manifest.sourceId, sourceId);
    assert.equal("electronVersion" in staged.manifest, false);

    const zipPath = resolve(root, `LCode-Computer-Use-1.0.8-${platform}-${arch}.zip`);
    const zipSha = await createDeterministicNodeCuaZip(staged.runtimeRoot, zipPath);
    const imported = await importNodeCuaReleaseArchive({
      archive: zipPath,
      sha256: zipSha,
      platform,
      arch,
      version: "1.0.8",
      resourcesDir: resolve(root, `imported-${platform}`),
      verifyWindowsPe: platform === "win32",
    });
    await verifyEmbeddedNodeCuaRelease(imported);
    assert.ok((await readdir(imported.runtimePath)).includes("runtime-manifest.json"));

    await assert.rejects(
      importNodeCuaReleaseArchive({
        archive: zipPath,
        sha256: zipSha,
        platform,
        arch: arch === "x64" ? "arm64" : "x64",
        version: "1.0.8",
        resourcesDir: resolve(root, `wrong-arch-${platform}`),
      }),
      /identity mismatch/u,
    );

    await writeFile(join(imported.runtimePath, "helper-entry.js"), "tampered\n");
    await assert.rejects(verifyEmbeddedNodeCuaRelease(imported), /changed/u);
  }
});

test("rejects zip-slip traversal paths in Node Helper ZIP archives", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-cua-zipslip-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const evilPayload = join(root, "evil.txt");
  await writeFile(evilPayload, "escaped");
  const zipPath = join(root, "evil.zip");
  const zipfile = new yazl.ZipFile();
  zipfile.addFile(evilPayload, "AA/escaped.txt");
  zipfile.end();
  await pipeline(zipfile.outputStream, createWriteStream(zipPath));
  const patchedBytes = Buffer.from(
    (await readFile(zipPath)).toString("latin1").replaceAll("AA/escaped.txt", "../escaped.txt"),
    "latin1",
  );
  await writeFile(zipPath, patchedBytes);
  const zipSha = createHash("sha256").update(patchedBytes).digest("hex");

  await assert.rejects(
    importNodeCuaReleaseArchive({
      archive: zipPath,
      sha256: zipSha,
      platform: "win32",
      arch: "x64",
      version: "1.0.8",
      resourcesDir: join(root, "resources"),
    }),
    /invalid relative path|canonical relative path/iu,
  );
});
