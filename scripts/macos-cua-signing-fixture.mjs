import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import {
  MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME,
  stageMacCuaHelperApp,
} from "./macos-helper-app.mjs";
import { createMacOsPipPresenter } from "../src/pip/pip-presentation-macos.js";
import {
  importMacCuaReleaseArchive,
  MAC_CUA_SIGN_IGNORE,
  signAndArchiveMacCuaRelease,
  verifyEmbeddedMacCuaRelease,
} from "./release-artifact.mjs";

const exec = promisify(execFile);

export async function verifyMacPipCommands(appPath) {
  const presenter = await createMacOsPipPresenter({
    executablePath: resolve(appPath, "Contents/MacOS", MAC_CUA_PIP_PRESENTER_EXECUTABLE_NAME),
  });
  // 真正保持 stdin 打开并等待短帧回执，才能发现读满 64 KiB 才返回的死锁。
  try {
    await presenter.show({
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      width: 1,
      height: 1,
    });
    await presenter.hide();
  } finally {
    await presenter.dispose();
  }
}

export async function verifyMacPermissionBinding(result, arch) {
  const nativeKoffi = `Contents/Resources/runtime/node_modules/koffi/build/koffi/darwin_${arch}/koffi.node`;
  assert.deepEqual(
    result.manifest.signedMutablePaths.filter((path) => path.endsWith("/koffi.node")),
    [nativeKoffi],
  );
  assert.deepEqual(await readdir(resolve(result.runtimeRoot, "node_modules/koffi/build/koffi")), [
    `darwin_${arch}`,
  ]);
}

export async function verifyMacCuaIcon(appRoot, plist, manifest) {
  assert.ok(manifest.files.some((file) => file.path === "Contents/Info.plist"));
  assert.match(plist, /<key>CFBundleIconFile<\/key>\s*<string>LCode Computer Use\.icns<\/string>/u);
  const iconPath = "Contents/Resources/LCode Computer Use.icns";
  const icon = await readFile(resolve(appRoot, iconPath));
  assert.deepEqual(icon, await readFile(resolve(import.meta.dirname, "../build/icon.icns")));
  assert.equal(
    manifest.files.find((file) => file.path === iconPath)?.sha256,
    createHash("sha256").update(icon).digest("hex"),
  );
  assert.ok(!manifest.signedMutablePaths.includes(iconPath));
}

export async function verifyMacCuaSignatureRewrite(fixture) {
  const signaturePath = "Contents/_CodeSignature/CodeResources";
  const nestedSignaturePath = `Contents/Resources/runtime/${signaturePath}`;
  let bootstrapSource;
  const result = await stageMacCuaHelperApp({
    ...fixture,
    async prepareSeaExecutable(input) {
      bootstrapSource = input.bootstrapSource;
      await fixture.prepareSeaExecutable(input);
    },
    async sealExecutable(path) {
      await fixture.sealExecutable(path);
      const bundleRoot = resolve(dirname(path), "../..");
      for (const relativePath of [signaturePath, nestedSignaturePath]) {
        const file = resolve(bundleRoot, relativePath);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, "staged resource");
      }
    },
  });
  await writeFile(resolve(result.appRoot, signaturePath), "release signature");
  const bootstrap = `process.execPath = ${JSON.stringify(result.executablePath)};\n${bootstrapSource}`;
  const launch = () => exec(process.execPath, ["--eval", bootstrap]);
  assert.match((await launch()).stdout, /^helper-entry\s*$/u);
  assert.ok(!result.manifest.files.some((file) => file.path === signaturePath));
  await writeFile(resolve(result.appRoot, nestedSignaturePath), "changed runtime file");
  await assert.rejects(
    launch(),
    /hash mismatch for Contents\/Resources\/runtime\/Contents\/_CodeSignature\/CodeResources/u,
  );
}

export async function verifyNativeMacCuaSigning(fixture) {
  await copyFile(
    resolve(import.meta.dirname, "../src/helper/macos-permission-preflight.js"),
    resolve(fixture.lcodeCuaRoot, "macos-permission-preflight.js"),
  );
  await writeFile(
    resolve(fixture.lcodeCuaRoot, "helper-entry.js"),
    `
    import { queryMacPermission } from "./macos-permission-preflight.js";
    export const parseHelperArguments = (args) => args;
    export async function runHelperProcess() {
      const ax = await queryMacPermission("accessibility");
      const screen = await queryMacPermission("screen_recording");
      console.log(JSON.stringify([ax, screen]));
    }
  `,
  );
  const appRoot = resolve(fixture.resourcesDir, "../..");
  const source = resolve(dirname(appRoot), "launcher.c");
  await writeFile(source, "int main(void) { return 0; }\n");
  await writeFile(
    resolve(appRoot, "Contents/Info.plist"),
    '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.lcode.fixture</string><key>CFBundleExecutable</key><string>LCode</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  await mkdir(resolve(appRoot, "Contents/MacOS"), { recursive: true });
  await exec("xcrun", ["clang", source, "-o", resolve(appRoot, "Contents/MacOS/LCode")]);
  const nodeExecutablePath = await realpath(process.execPath);
  const identity = {
    version: "1.0.0",
    sourceId: createHash("sha256").update("fixture").digest("hex"),
    arch: process.arch,
  };
  const result = await stageMacCuaHelperApp({
    ...fixture,
    resourcesDir: resolve(dirname(appRoot), "independent"),
    buildIdentity: identity.sourceId,
    sourceId: identity.sourceId,
    appVersion: identity.version,
    targetPlatform: { os: "darwin", arch: process.arch, key: `darwin-${process.arch}` },
    nodeExecutablePath,
    nodeSha256: createHash("sha256")
      .update(await readFile(nodeExecutablePath))
      .digest("hex"),
    readExecutableArchs: undefined,
    prepareSeaExecutable: undefined,
    sealExecutable: undefined,
    compilePipPresenter: async ({ sourcePath, targetPath, targetTriple }) => {
      await exec("xcrun", [
        "--sdk",
        "macosx",
        "swiftc",
        "-swift-version",
        "5",
        "-target",
        targetTriple,
        sourcePath,
        "-o",
        targetPath,
        "-framework",
        "AppKit",
      ]);
      // arm64 linker 可能自动签名；主动移除它，保证两个 runner 都覆盖 x64 的失败前提。
      try {
        await exec("/usr/bin/codesign", ["--remove-signature", targetPath]);
      } catch (error) {
        assert.match(error.stderr ?? "", /code object is not signed at all/u);
      }
      await assert.rejects(exec("/usr/bin/codesign", ["--verify", "--strict", targetPath]));
    },
  });
  await exec("/usr/bin/codesign", ["--verify", "--strict", result.presenterPath]);
  const archive = resolve(dirname(appRoot), "release.zip");
  const sha256 = await signAndArchiveMacCuaRelease(result.appRoot, archive, identity, {
    identity: "-",
    requireAdhoc: true,
    hardenedRuntime: false,
  });
  const release = await importMacCuaReleaseArchive({
    archive,
    sha256,
    ...identity,
    resourcesDir: fixture.resourcesDir,
  });
  const { signAsync } = createRequire(import.meta.url)("@electron/osx-sign");
  const signedPaths = [];
  const ignorePattern = new RegExp(MAC_CUA_SIGN_IGNORE, "u");
  await signAsync({
    app: appRoot,
    identity: "-",
    identityValidation: false,
    platform: "darwin",
    preAutoEntitlements: false,
    gatekeeperAssess: false,
    strictVerify: true,
    // 修复：@electron/osx-sign 1.3.3 的 validateOptsIgnore(ignore) 仅在非数组时返回 [ignore]，
    // 传入数组会返回 undefined 导致 ignore 完全失效。改用与 electron-builder 一致的函数形式。
    ignore: (path) => ignorePattern.test(path),
    optionsForFile: (path) => {
      signedPaths.push(path);
      return {
        hardenedRuntime: false,
        timestamp: "none",
        entitlements: resolve(import.meta.dirname, "../build/entitlements.mac.inherit.plist"),
      };
    },
  });
  assert.ok(signedPaths.includes(appRoot));
  assert.ok(!signedPaths.some((path) => ignorePattern.test(path)));
  await verifyEmbeddedMacCuaRelease(release, appRoot);
  await verifyMacPipCommands(release.appPath);
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", appRoot]);
  const icon = await exec("/usr/bin/sips", [
    "-g",
    "format",
    resolve(release.appPath, "Contents/Resources/LCode Computer Use.icns"),
  ]);
  assert.match(icon.stdout, /format: icns/u);
  // 单独验签无法发现 SEA 清单拒绝已重签资源，必须实跑到入口模块。
  const { stdout } = await exec(
    resolve(release.appPath, "Contents/MacOS/LCode Computer Use"),
    ["--fixture"],
    { timeout: 10_000 },
  );
  const grants = JSON.parse(stdout);
  assert.equal(grants.length, 2);
  assert.ok(grants.every((state) => typeof state === "boolean"));
}
