import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  importMacCuaReleaseArchive,
  verifyEmbeddedMacCuaRelease,
  MAC_CUA_SIGN_IGNORE,
} from "./macos-cua-release-artifact.mjs";
import {
  createMacCuaBuildVersion,
  MAC_CUA_HELPER_APP_NAME,
  MAC_CUA_HELPER_BUNDLE_ID,
} from "./macos-cua-helper-app.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lcode-signed-helper-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceId = "a".repeat(64);
  const version = "1.0.0";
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

test("imports a verified Helper and detects changes made during outer signing", async (t) => {
  const { options } = await fixture(t);
  const release = await importMacCuaReleaseArchive(options);
  const second = await importMacCuaReleaseArchive({
    ...options,
    resourcesDir: join(options.resourcesDir, "second"),
  });
  assert.equal(second.digest, release.digest);
  await verifyEmbeddedMacCuaRelease(release);
  const binary = join(release.appPath, "Contents", "MacOS", "LCode Computer Use");
  assert.equal(await readFile(binary, "utf8"), "signed executable");
  await writeFile(binary, "outer signer changed bytes");
  await assert.rejects(verifyEmbeddedMacCuaRelease(release), /changed/u);
  assert.ok(new RegExp(MAC_CUA_SIGN_IGNORE).test(release.appPath));
  assert.ok(new RegExp(MAC_CUA_SIGN_IGNORE).test(binary));
  assert.ok(!new RegExp(MAC_CUA_SIGN_IGNORE).test(release.appPath + " Other"));
});

test("rejects missing or incorrect archive hash before extraction", async (t) => {
  const { options, extractions } = await fixture(t);
  await assert.rejects(importMacCuaReleaseArchive({ ...options, archive: undefined }), /ARCHIVE/u);
  for (const sha256 of [undefined, "f".repeat(64)]) {
    await assert.rejects(importMacCuaReleaseArchive({ ...options, sha256 }), /sha256/i);
  }
  assert.equal(extractions(), 0);
});

test("a failed retry preserves the imported Helper and cleans extraction staging", async (t) => {
  const { options } = await fixture(t);
  const initial = await importMacCuaReleaseArchive(options);
  await assert.rejects(
    importMacCuaReleaseArchive({
      ...options,
      extract: async (zip, destination) => {
        await options.extract(zip, destination);
        await writeFile(join(destination, "unexpected.txt"), "foreign archive root");
      },
    }),
    /archive root/u,
  );
  await verifyEmbeddedMacCuaRelease(initial);
  assert.deepEqual(await readdir(join(options.resourcesDir, "cua-helper")), [
    MAC_CUA_HELPER_APP_NAME,
  ]);
});

test("rejects an archive for a different source, architecture or version, and invalid signatures", async (t) => {
  const { options } = await fixture(t);
  for (const overrides of [{ arch: "x64" }, { version: "1.0.1" }, { sourceId: "b".repeat(64) }]) {
    await assert.rejects(importMacCuaReleaseArchive({ ...options, ...overrides }), /identity/u);
  }
  await assert.rejects(
    importMacCuaReleaseArchive({
      ...options,
      verifySignature: async () => {
        throw Error("invalid signature");
      },
    }),
    /invalid signature/u,
  );
});
