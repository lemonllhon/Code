import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateRawSync, gunzipSync } from "node:zlib";
import YAML from "yaml";
import { expectedArtifactNames, stageReleaseArtifacts } from "./stage-release-artifacts.mjs";

test("six native targets get exact architecture and version artifacts", async () => {
  const targets = [
    ["mac", "x64", 4],
    ["mac", "arm64", 4],
    ["win", "x64", 3],
    ["win", "arm64", 3],
    ["linux", "x64", 5],
    // 上游 electron-builder 不生成时，staging 仍必须补齐 Linux arm64 更新清单。
    ["linux", "arm64", 5],
  ];
  for (const [os, arch, count] of targets) {
    assert.equal(expectedArtifactNames("3.14.2", os, arch).length, count);
  }
  assert.deepEqual(expectedArtifactNames("3.14.2", "linux", "x64"), [
    "LCode-3.14.2-linux-x86_64.AppImage",
    "LCode-3.14.2-linux-amd64.deb",
    "LCode-3.14.2-linux-x86_64.rpm",
    "LCode-3.14.2-linux-x64.pkg.tar.zst",
    "latest-linux-x64.yml",
  ]);
  assert.deepEqual(expectedArtifactNames("3.14.2", "linux", "arm64"), [
    "LCode-3.14.2-linux-arm64.AppImage",
    "LCode-3.14.2-linux-arm64.deb",
    "LCode-3.14.2-linux-aarch64.rpm",
    "LCode-3.14.2-linux-aarch64.pkg.tar.zst",
    "latest-linux-arm64.yml",
  ]);
  assert.deepEqual(expectedArtifactNames("3.14.2", "win", "x64"), [
    "LCode-3.14.2-win-x64.exe",
    "LCode-3.14.2-win-x64.exe.blockmap",
    "latest-win-x64.yml",
  ]);

  const directory = await mkdtemp(join(tmpdir(), "lcode-release-assets-"));
  try {
    const distDir = join(directory, "dist");
    const outputDir = join(directory, "out");
    await mkdir(distDir);
    const macNames = expectedArtifactNames("3.14.2", "mac", "arm64");
    const macInstallers = macNames.slice(0, 2);
    for (const name of macNames) await writeFile(join(distDir, name), name);
    await writeFile(
      join(distDir, "latest-mac.yml"),
      YAML.stringify({
        version: "3.14.2",
        files: macInstallers.map((url) => ({ url, sha512: "stale", size: 0 })),
        path: macInstallers[1],
        sha512: "stale",
        releaseName: "preserved",
      }),
    );
    await writeFile(join(distDir, "LCode-3.14.1-mac-arm64.dmg"), "old");
    await writeFile(join(distDir, "LCode-3.14.2-mac-x64.dmg"), "wrong arch");
    const names = await stageReleaseArtifacts({
      version: "3.14.2",
      os: "mac",
      arch: "arm64",
      distDir,
      outputDir,
    });
    assert.deepEqual(names, expectedArtifactNames("3.14.2", "mac", "arm64"));
    assert.deepEqual(await readFile(join(outputDir, names[0]), "utf8"), names[0]);
    // 最终清单保留上游字段，但摘要必须以完成内签/重打包后的最终字节重算。
    const manifest = YAML.parse(await readFile(join(outputDir, "latest-mac-arm64.yml"), "utf8"));
    assert.equal(manifest.releaseName, "preserved");
    assert.equal(manifest.path, "LCode-3.14.2-mac-arm64.zip");
    for (const file of manifest.files) {
      assert.equal(file.size, file.url.length);
      assert.equal(file.sha512, createHash("sha512").update(file.url).digest("base64"));
    }
    assert.equal(manifest.sha512, manifest.files[1].sha512);
    assert.equal(manifest.files[0].lcodeBlockMap, true);
    const map = JSON.parse(gunzipSync(await readFile(join(outputDir, names[2]))).toString());
    assert.equal(map.version, "2");
    assert.deepEqual(map.files[0].sizes, [manifest.files[0].size]);
    await assert.rejects(
      stageReleaseArtifacts({ version: "3.14.2", os: "win", arch: "x64", distDir, outputDir }),
      /missing.*win-x64/iu,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("every native target stages its own parseable manifest with final package checksums", async () => {
  const version = "9.8.7";
  const targets = [
    ["mac", "x64", "latest-mac.yml"],
    ["mac", "arm64", "latest-mac.yml"],
    ["win", "x64", "latest.yml"],
    ["win", "arm64", "latest.yml"],
    ["linux", "x64", "latest-linux.yml"],
    // Linux arm64 用缺少上游清单的真实例外验证确定性生成路径。
    ["linux", "arm64", null],
  ];
  const directory = await mkdtemp(join(tmpdir(), "lcode-six-manifests-"));
  try {
    for (const [os, arch, sourceManifest] of targets) {
      const distDir = join(directory, `${os}-${arch}-dist`);
      const outputDir = join(directory, `${os}-${arch}-out`);
      await mkdir(distDir);
      const manifestName = `latest-${os}-${arch}.yml`;
      const installers = expectedArtifactNames(version, os, arch).filter(
        (name) => name !== manifestName && !name.endsWith(".blockmap"),
      );
      for (const name of installers) {
        const bytes = Buffer.from(`${os}-${arch}:${name}`);
        if (name.endsWith(".AppImage")) {
          const map = deflateRawSync(
            JSON.stringify({
              version: "2",
              files: [
                {
                  name: "file",
                  offset: 0,
                  sizes: [bytes.length],
                  checksums: [createHash("sha512").update(bytes).digest("base64")],
                },
              ],
            }),
          );
          const footer = Buffer.alloc(4);
          footer.writeUInt32BE(map.length);
          await writeFile(join(distDir, name), Buffer.concat([bytes, map, footer]));
        } else {
          await writeFile(join(distDir, name), bytes);
        }
      }
      if (sourceManifest) {
        await writeFile(
          join(distDir, sourceManifest),
          YAML.stringify({
            version,
            files: installers.map((url) => ({ url, size: 1, sha512: "stale" })),
            path: installers[0],
            sha512: "stale",
          }),
        );
      }

      await stageReleaseArtifacts({ version, os, arch, distDir, outputDir });
      const manifest = YAML.parse(await readFile(join(outputDir, manifestName), "utf8"));
      assert.equal(manifest.version, version);
      assert.deepEqual(manifest.files.map(({ url }) => url).toSorted(), installers.toSorted());
      for (const file of manifest.files) {
        const bytes = await readFile(join(outputDir, file.url));
        assert.equal(file.size, bytes.length);
        assert.equal(file.sha512, createHash("sha512").update(bytes).digest("base64"));
        if (file.url.endsWith(".AppImage")) {
          assert.equal(file.blockMapSize, bytes.readUInt32BE(bytes.length - 4));
        }
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unsigned desktop updates share one verified artifact contract", async () => {
  const root = join(import.meta.dirname, "..");
  const [autoUpdaterSource, runtimeDefaultsSource, providerSource, builderSource] =
    await Promise.all([
      readFile(join(root, "packages/desktop/src/main/updates/autoUpdater.ts"), "utf8"),
      readFile(
        join(root, "packages/desktop/src/main/updates/autoUpdaterRuntimeDefaults.ts"),
        "utf8",
      ),
      readFile(join(root, "packages/desktop/src/main/updates/manifestUpdateProvider.ts"), "utf8"),
      readFile(join(root, "packages/desktop/electron-builder.config.js"), "utf8"),
    ]);
  assert.match(autoUpdaterSource, /selectVerifiedUpdateArtifact\(info\)/u);
  assert.match(autoUpdaterSource, /downloadMacUpdateArtifact\(\{/u);
  assert.match(autoUpdaterSource, /await openMacUpdateDmgAfterExit\(\{/u);
  assert.doesNotMatch(autoUpdaterSource, /shell\.openPath\(/u);
  // 修复依据：3d09056f 将 autoInstallOnAppQuit 默认策略抽离至 autoUpdaterRuntimeDefaults.ts，
  // 同时校验调用关系与 Linux-only 自动退出安装不变式，避免重构再次脱钩。
  assert.match(autoUpdaterSource, /configureAutoUpdaterRuntimeDefaults\(\s*autoUpdater\b/u);
  assert.match(
    runtimeDefaultsSource,
    /updater\.autoInstallOnAppQuit\s*=\s*platform\s*===\s*"linux"/u,
  );
  assert.match(providerSource, /lcodeManifestBaseUrl:\s*this\.resolveBaseUrl\.href/u);
  assert.match(providerSource, /lcodeInstallExtensions:\s*this\.installArtifactExtensions/u);
  assert.match(providerSource, /if \(!fileInfo\.sha512\)/u);
  assert.match(providerSource, /Number\.isSafeInteger\(fileInfo\.size\)/u);
  // 功能原因：electron-updater 只有在 app-update.yml 声明 publisherName 时才强制
  // Authenticode 发布者校验；未签名默认通道不能生成这个字段。
  assert.doesNotMatch(builderSource, /\bpublisherName\s*:/u);
  assert.doesNotMatch(autoUpdaterSource, /disable.*(?:Gatekeeper|signature)|allow.*unsigned/iu);
});
