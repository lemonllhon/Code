import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import YAML from "yaml";
import { fetchHelperArchive, publishHelperRelease } from "./macos-cua-release-registry.mjs";

const inputs = { version: "1.0.0", sourceId: "1".repeat(64) };
const commit = "2".repeat(40);
const receiptName = "macos-cua-helper-release.json";
const archive = (arch) => `LCode-Computer-Use-1.0.0-darwin-${arch}.zip`;
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "cua-registry-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let release;
  const files = new Map();
  const writes = [];
  for (const arch of ["arm64", "x64"]) await writeFile(join(dir, archive(arch)), arch);
  const api = {
    async tagCommit() {
      return commit;
    },
    async get() {
      return (
        release && {
          ...release,
          assets: [...files].map(([name, bytes]) => ({
            name,
            size: bytes.length,
            state: "uploaded",
            digest: "sha256:" + sha(bytes),
          })),
        }
      );
    },
    async create(notes) {
      release = { body: notes, isDraft: true };
      writes.push("create");
    },
    async upload(file) {
      assert.ok(release.isDraft && !files.has(basename(file)));
      files.set(basename(file), await readFile(file));
      writes.push(basename(file));
    },
    async download(name, file) {
      await writeFile(file, files.get(name));
    },
    async publish() {
      release.isDraft = false;
      writes.push("publish");
    },
  };
  return { dir, api, files, writes, run: () => publishHelperRelease(api, inputs, commit, dir) };
}

test("retry preserves a previously uploaded signed archive, then published versions are read-only", async (t) => {
  const { api, dir, files, writes, run } = await fixture(t);
  const upload = api.upload;
  api.upload = async (path) => {
    if (files.size === 1) throw new Error("upload interrupted");
    await upload(path);
  };
  await assert.rejects(run(), /interrupted/u);
  await assert.rejects(publishHelperRelease(api, inputs, "3".repeat(40), dir), /source/u);
  const first = [...files.keys()][0];
  const firstHash = sha(files.get(first));
  await writeFile(join(dir, first), "rebuilt with different signatures");
  api.upload = upload;
  await run();
  assert.equal(sha(files.get(first)), firstHash);
  const mutations = [...writes];
  await run();
  assert.deepEqual(writes, mutations);
  assert.equal(files.size, 3);
  const receipt = JSON.parse(files.get(receiptName));
  assert.equal(receipt.sourceCommit, commit);
  assert.equal(receipt.assets.arm64.sha256, sha(files.get(archive("arm64"))));
});

test("desktop verifies fingerprint and every receipt digest before accepting the downloaded architecture", async (t) => {
  const { api, dir, files, run } = await fixture(t);
  await run();
  const result = await fetchHelperArchive(api, inputs, "x64", dir);
  assert.equal(result.sha256, sha("x64"));
  assert.equal(await readFile(result.path, "utf8"), "x64");
  await assert.rejects(
    fetchHelperArchive(api, { ...inputs, sourceId: "4".repeat(64) }, "x64", dir),
    /source/u,
  );
  const download = api.download;
  api.download = async (name, file) =>
    name === archive("x64") ? writeFile(file, "bad") : download(name, file);
  await assert.rejects(fetchHelperArchive(api, inputs, "x64", dir), /digest/u);
  files.set(archive("arm64"), Buffer.from("changed after publication"));
  await assert.rejects(fetchHelperArchive(api, inputs, "x64", dir), /digest/u);
});

test("a moved component tag is rejected before downloading a released asset", async (t) => {
  const { api, dir, run } = await fixture(t);
  await run();
  api.tagCommit = async () => "9".repeat(40);
  api.download = () => assert.fail("moved tag caused a download");
  await assert.rejects(fetchHelperArchive(api, inputs, "arm64", dir), /source/u);
});

test("a dedicated Helper tag builds on both native runners and only its publisher has write access", async () => {
  const workflow = YAML.parse(
    await readFile(
      new URL("../.github/workflows/macos-cua-helper-release.yml", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(workflow.on.push.tags, ["cua-helper-v*"]);
  assert.deepEqual(workflow.jobs.build.strategy.matrix.include.map(({ arch }) => arch).sort(), [
    "arm64",
    "x64",
  ]);
  assert.equal(workflow.jobs.build.permissions.contents, "read");
  assert.equal(workflow.jobs.publish.permissions.contents, "write");
  assert.equal(workflow.jobs.publish.needs, "build");
  const desktop = YAML.parse(
    await readFile(new URL("../.github/workflows/desktop-release.yml", import.meta.url), "utf8"),
  );
  const importStep = desktop.jobs.build.steps.find((step) =>
    step.run?.includes("macos-cua-release-registry.mjs fetch"),
  );
  assert.equal(importStep?.if, "runner.os == 'macOS'");
});

test("retry cleans up a stale starter asset on a draft release and re-uploads it", async (t) => {
  const { api, files, run } = await fixture(t);
  const deleted = [];
  api.deleteAsset = async (name) => {
    deleted.push(name);
    files.delete(name);
  };
  const originalGet = api.get;
  let injectedStarter = false;
  api.get = async () => {
    const release = await originalGet();
    if (release && release.isDraft && !injectedStarter) {
      injectedStarter = true;
      release.assets.push({ name: archive("arm64"), state: "starter", digest: "" });
    }
    return release;
  };
  await run();
  assert.deepEqual(deleted, [archive("arm64")]);
});
