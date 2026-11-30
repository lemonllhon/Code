import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { readMacCuaReleaseInputs } from "./macos-cua-release-inputs.mjs";

const repository = resolve(import.meta.dirname, "../../..");

test("desktop versions and unrelated dependencies can share an archive; Helper code, native inputs and node changes require a release", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-helper-inputs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // 夹具保留实际构建配方，运行入口则用两级本地依赖复现一条可变更路径。
  for (const path of [
    "packages/desktop/scripts",
    "packages/desktop/build/entitlements.mac.inherit.plist",
    "packages/desktop/build/icon.icns",
    "packages/desktop/native/macos-cua-pip-presenter",
    "packages/desktop/resources/macos-cua-helper-release.json",
    "packages/lcode-cua/package.json",
    ".github/workflows/macos-cua-helper-release.yml",
    "mise.toml",
    "pnpm-lock.yaml",
  ]) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(repository, path), destination, { recursive: true });
  }
  const runtime = join(root, "packages/lcode-cua");
  await writeFile(join(runtime, "helper-entry.js"), 'import "./input.js";\n');
  await writeFile(join(runtime, "input.js"), "export const value = 1;\n");
  await writeFile(join(runtime, "xa11y-native-loader.js"), "export {};\n");
  const first = await readMacCuaReleaseInputs(root);
  assert.match(first.sourceId, /^[a-f0-9]{64}$/u);
  await writeFile(join(root, "package.json"), '{"version":"123.0.0"}');
  await writeFile(join(runtime, "unrelated.test.js"), "export {};");
  const lockPath = join(root, "pnpm-lock.yaml");
  const lock = await readFile(lockPath, "utf8");
  const changedReact = lock.replace(
    /(\n  react@[^:\n]+:\r?\n\s+resolution: \{integrity: sha512-)[^}]+/u,
    "$1different",
  );
  assert.notEqual(changedReact, lock);
  await writeFile(lockPath, changedReact);
  assert.deepEqual(await readMacCuaReleaseInputs(root), first);
  await writeFile(join(runtime, "input.js"), "export const value = 2;\n");
  assert.notEqual((await readMacCuaReleaseInputs(root)).sourceId, first.sourceId);
  await writeFile(join(runtime, "input.js"), "export const value = 1;\r\n");
  assert.equal((await readMacCuaReleaseInputs(root)).sourceId, first.sourceId);
  const changed = lock.replace(
    /(koffi@[^:\n]+:\r?\n\s+resolution: \{integrity: sha512-)[^}]+/u,
    "$1different",
  );
  assert.notEqual(changed, lock);
  await writeFile(lockPath, changed);
  assert.notEqual((await readMacCuaReleaseInputs(root)).sourceId, first.sourceId);
  await writeFile(lockPath, lock);
  const releasePath = join(root, "packages/desktop/resources/macos-cua-helper-release.json");
  await writeFile(releasePath, JSON.stringify({ version: "123.0.0" }));
  const nextRelease = await readMacCuaReleaseInputs(root);
  assert.equal(nextRelease.version, "123.0.0");
  assert.notEqual(nextRelease.sourceId, first.sourceId);
  await writeFile(releasePath, JSON.stringify({ version: first.version }));
  await writeFile(join(root, "mise.toml"), '[tools]\nnode = "99.9.9"\n');
  assert.notEqual((await readMacCuaReleaseInputs(root)).sourceId, first.sourceId);
});
