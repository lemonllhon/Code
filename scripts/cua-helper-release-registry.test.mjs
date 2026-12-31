import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import YAML from "yaml";
import {
  fetchHelperArchive,
  helperArchiveName,
  readPinnedCuaHelperReleaseConfig,
  RECEIPT_NAME,
  RELEASE_TARGETS,
} from "./cua-helper-release-registry.mjs";

const repoRoot = resolve(import.meta.dirname, "..");
const version = "1.0.11";
const sourceId = "1".repeat(64);
const sourceCommit = "2".repeat(40);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function createPublishedReleaseFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "cua-registry-consumer-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = new Map();
  const receiptAssets = {};
  for (const targetKey of RELEASE_TARGETS) {
    const name = helperArchiveName(version, targetKey);
    const payload = Buffer.from(`archive-payload-${targetKey}`, "utf8");
    files.set(name, payload);
    receiptAssets[targetKey] = { name, sha256: sha(payload) };
  }
  const receiptBytes = Buffer.from(
    JSON.stringify(
      {
        schemaVersion: 2,
        version,
        sourceId,
        sourceCommit,
        assets: receiptAssets,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  files.set(RECEIPT_NAME, receiptBytes);

  const release = {
    isDraft: false,
    body: JSON.stringify({
      schemaVersion: 2,
      version,
      sourceId,
      sourceCommit,
    }),
  };

  const api = {
    async tagCommit() {
      return sourceCommit;
    },
    async get() {
      return {
        ...release,
        assets: [...files].map(([name, bytes]) => ({
          name,
          size: bytes.length,
          state: "uploaded",
          digest: `sha256:${sha(bytes)}`,
        })),
      };
    },
    async download(name, destination) {
      await writeFile(destination, files.get(name));
    },
  };
  return { dir, files, release, api };
}

test(`reads pinned Helper version ${version} without coupling main-branch source hashes`, async () => {
  const config = await readPinnedCuaHelperReleaseConfig(repoRoot);
  assert.equal(config.version, version);
  assert.deepEqual(Object.keys(config), ["version"]);
});

test("fetches and verifies macOS, Windows and Linux archives against the 6-platform receipt", async (t) => {
  const { dir, files, api } = await createPublishedReleaseFixture(t);
  for (const [platformArg, arch, expectedKey] of [
    ["mac", "arm64", "darwin-arm64"],
    ["mac", "x64", "darwin-x64"],
    ["win", "x64", "win32-x64"],
    ["win32", "arm64", "win32-arm64"],
    ["linux", "x64", "linux-x64"],
    ["linux", "arm64", "linux-arm64"],
  ]) {
    const out = join(dir, expectedKey);
    const result = await fetchHelperArchive(api, { version }, platformArg, arch, out);
    assert.equal(result.targetKey, expectedKey);
    assert.equal(result.sourceId, sourceId);
    assert.equal(result.sha256, sha(files.get(helperArchiveName(version, expectedKey))));
    assert.deepEqual(
      await readFile(result.path),
      files.get(helperArchiveName(version, expectedKey)),
    );
  }
});

test("rejects moved tags, draft releases, corrupted downloads and tampered sibling archives", async (t) => {
  const { dir, files, release, api } = await createPublishedReleaseFixture(t);

  release.isDraft = true;
  await assert.rejects(fetchHelperArchive(api, { version }, "win", "x64", join(dir, "draft")), {
    message: `Publish cua-helper-v${version} before packaging LCode`,
  });
  release.isDraft = false;

  const originalTagCommit = api.tagCommit;
  api.tagCommit = async () => "9".repeat(40);
  await assert.rejects(
    fetchHelperArchive(api, { version }, "mac", "arm64", join(dir, "moved-tag")),
    /metadata/u,
  );
  api.tagCommit = originalTagCommit;

  const originalDownload = api.download;
  api.download = async (name, file) =>
    name === helperArchiveName(version, "win32-x64")
      ? writeFile(file, "corrupted-bytes")
      : originalDownload(name, file);
  await assert.rejects(
    fetchHelperArchive(api, { version }, "win", "x64", join(dir, "corrupt")),
    /digest/u,
  );
  api.download = originalDownload;

  files.set(helperArchiveName(version, "linux-arm64"), Buffer.from("mutated-post-publish"));
  await assert.rejects(
    fetchHelperArchive(api, { version }, "win", "x64", join(dir, "sibling-tampered")),
    /digest/u,
  );
});

test("desktop-release workflow fetches all 6 platforms and main branch contains no duplicate Helper tag workflow", async () => {
  assert.equal(existsSync(join(repoRoot, ".github/workflows/macos-cua-helper-release.yml")), false);
  const desktop = YAML.parse(
    await readFile(join(repoRoot, ".github/workflows/desktop-release.yml"), "utf8"),
  );
  assert.equal(desktop.jobs["build-cua-linux-addon"], undefined);
  const fetchStep = desktop.jobs.build.steps.find((step) =>
    step.run?.includes("cua-helper-release-registry.mjs fetch"),
  );
  assert.ok(fetchStep);
  assert.equal(fetchStep.if, undefined);
});
