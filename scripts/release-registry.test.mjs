import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import YAML from "yaml";
import yazl from "yazl";
import {
  fetchHelperArchive,
  helperArchiveName,
  publishHelperRelease,
  RECEIPT_NAME,
  RELEASE_TARGETS,
} from "./release-registry.mjs";

const inputs = { version: "1.0.7", sourceId: "1".repeat(64) };
const commit = "2".repeat(40);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function writeSyntheticTargetZip(dir, targetKey) {
  const [platform, arch] = targetKey.split("-");
  const manifestPath = join(dir, `.manifest-${targetKey}.json`);
  const manifest =
    platform === "darwin"
      ? {
          schemaVersion: 1,
          platform: "darwin",
          arch,
          appVersion: inputs.version,
          sourceId: inputs.sourceId,
        }
      : {
          schemaVersion: 1,
          platform,
          arch,
          helperVersion: inputs.version,
          sourceId: inputs.sourceId,
        };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const archivePath = join(dir, helperArchiveName(inputs.version, targetKey));
  const zipfile = new yazl.ZipFile();
  zipfile.addFile(
    manifestPath,
    platform === "darwin"
      ? "LCode Computer Use.app/Contents/Resources/runtime-manifest.json"
      : "runtime-manifest.json",
  );
  zipfile.end();
  await pipeline(zipfile.outputStream, createWriteStream(archivePath));
  await rm(manifestPath, { force: true });
  return archivePath;
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "cua-registry-6p-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let release;
  const files = new Map();
  const writes = [];
  for (const targetKey of RELEASE_TARGETS) {
    await writeSyntheticTargetZip(dir, targetKey);
  }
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

test("publishes all 6 platform archives + schemaVersion 2 receipt, preserving uploaded drafts on retry", async (t) => {
  const { api, dir, files, writes, run } = await fixture(t);
  const upload = api.upload;
  api.upload = async (path) => {
    if (files.size === 2) throw new Error("upload interrupted");
    await upload(path);
  };
  await assert.rejects(run(), /interrupted/u);
  await assert.rejects(publishHelperRelease(api, inputs, "3".repeat(40), dir), /source|metadata/u);
  const first = [...files.keys()][0];
  const firstHash = sha(files.get(first));
  api.upload = upload;
  await run();
  assert.equal(sha(files.get(first)), firstHash);
  const mutations = [...writes];
  await run();
  assert.deepEqual(writes, mutations);
  assert.equal(files.size, 7); // 6 platform zips + cua-helper-release.json
  const receipt = JSON.parse(files.get(RECEIPT_NAME).toString("utf8"));
  assert.equal(receipt.schemaVersion, 2);
  assert.equal(receipt.version, "1.0.7");
  assert.equal(receipt.sourceCommit, commit);
  assert.deepEqual(Object.keys(receipt.assets).sort(), [...RELEASE_TARGETS].sort());
});

test("fetches any of the 6 platforms without requiring caller sourceId coupling and rejects tampering", async (t) => {
  const { api, dir, files, run } = await fixture(t);
  await run();
  const outDir = join(dir, "fetched");
  const winResult = await fetchHelperArchive(api, { version: "1.0.7" }, "win", "x64", outDir);
  assert.equal(winResult.targetKey, "win32-x64");
  assert.equal(winResult.sourceId, inputs.sourceId);
  assert.equal(
    winResult.sha256,
    sha(files.get(helperArchiveName("1.0.7", "win32-x64"))),
  );

  const linuxResult = await fetchHelperArchive(api, { version: "1.0.7" }, "linux", "arm64", outDir);
  assert.equal(linuxResult.targetKey, "linux-arm64");

  files.set(helperArchiveName("1.0.7", "darwin-arm64"), Buffer.from("tampered after publish"));
  await assert.rejects(
    fetchHelperArchive(api, { version: "1.0.7" }, "win32", "x64", outDir),
    /digest/u,
  );
});

test("standalone cua-helper workflow builds Linux xa11y in manylinux_2_28 and all 6 platform targets", async () => {
  const workflow = YAML.parse(
    await readFile(new URL("../.github/workflows/cua-helper-release.yml", import.meta.url), "utf8"),
  );
  assert.deepEqual(workflow.on.push.tags, ["cua-helper-v*"]);
  assert.ok(workflow.jobs["build-linux-xa11y"]);
  const targets = workflow.jobs.build.strategy.matrix.include
    .map(({ platform, arch }) => `${platform}-${arch}`)
    .sort();
  assert.deepEqual(targets, [...RELEASE_TARGETS].sort());
  assert.equal(workflow.jobs.build.permissions.contents, "read");
  assert.equal(workflow.jobs.publish.permissions.contents, "write");
  assert.equal(workflow.jobs.publish.needs, "build");
});
