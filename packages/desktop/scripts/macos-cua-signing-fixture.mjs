import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { stageMacCuaHelperApp } from "./macos-cua-helper-app.mjs";

export async function verifyNativeMacCuaSigning(fixture) {
  const exec = promisify(execFile);
  const appRoot = resolve(fixture.resourcesDir, "../..");
  const source = resolve(dirname(appRoot), "launcher.c");
  await writeFile(source, "int main(void) { return 0; }\n");
  await exec("xcrun", ["clang", source, "-o", fixture.nodeExecutablePath]);
  await writeFile(
    resolve(appRoot, "Contents/Info.plist"),
    '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.lcode.fixture</string><key>CFBundleExecutable</key><string>LCode</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>',
  );
  await mkdir(resolve(appRoot, "Contents/MacOS"), { recursive: true });
  await copyFile(fixture.nodeExecutablePath, resolve(appRoot, "Contents/MacOS/LCode"));
  const result = await stageMacCuaHelperApp({
    ...fixture,
    targetPlatform: { os: "darwin", arch: process.arch, key: `darwin-${process.arch}` },
    nodeSha256: createHash("sha256")
      .update(await readFile(fixture.nodeExecutablePath))
      .digest("hex"),
    readExecutableArchs: undefined,
    // 回归只隔离 SEA 注入；使用真实 Mach-O、Swift 编译器和全部原生签名步骤。
    prepareSeaExecutable: ({ sourceNodePath, targetPath }) => copyFile(sourceNodePath, targetPath),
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
  const { signAsync } = createRequire(import.meta.url)("@electron/osx-sign");
  const signedPaths = [];
  await signAsync({
    app: appRoot,
    identity: "-",
    identityValidation: false,
    platform: "darwin",
    preAutoEntitlements: false,
    gatekeeperAssess: false,
    strictVerify: true,
    optionsForFile: (path) => {
      signedPaths.push(path);
      return {
        hardenedRuntime: false,
        timestamp: "none",
        entitlements: resolve(import.meta.dirname, "../build/entitlements.mac.inherit.plist"),
      };
    },
  });
  assert.ok(signedPaths.includes(result.executablePath));
  assert.ok(signedPaths.includes(result.presenterPath));
  assert.ok(signedPaths.includes(result.appRoot));
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", appRoot]);
}
