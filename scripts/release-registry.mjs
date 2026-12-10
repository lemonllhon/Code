import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import yauzl from "yauzl";

const run = promisify(execFile);
export const RELEASE_TARGETS = [
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "win32-arm64",
  "linux-x64",
  "linux-arm64",
];
export const RECEIPT_NAME = "cua-helper-release.json";
const commitPattern = /^[0-9a-f]{40}$/u;
const sha256Pattern = /^[0-9a-f]{64}$/u;

export function normalizeHelperPlatform(platform) {
  if (platform === "mac" || platform === "darwin") return "darwin";
  if (platform === "win" || platform === "win32") return "win32";
  if (platform === "linux") return "linux";
  throw new Error(`Unsupported Helper platform: ${String(platform)}`);
}

export function helperArchiveName(version, targetKey) {
  if (!RELEASE_TARGETS.includes(targetKey)) {
    throw new Error(`Unsupported Helper target: ${String(targetKey)}`);
  }
  return `LCode-Computer-Use-${version}-${targetKey}.zip`;
}

async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function assetDigest(release, name) {
  const matches = release.assets.filter((asset) => asset.name === name);
  const asset = matches[0];
  if (
    matches.length !== 1 ||
    asset.state !== "uploaded" ||
    !asset.size ||
    !/^sha256:[0-9a-f]{64}$/u.test(asset.digest)
  ) {
    throw new Error(`Missing or invalid GitHub asset digest for ${name}`);
  }
  return asset.digest.slice("sha256:".length);
}

function verifyReleaseNotes(release, { version, sourceId }, expectedCommit) {
  const notes = JSON.parse(release.body);
  if (
    notes.schemaVersion !== 2 ||
    notes.version !== version ||
    !sha256Pattern.test(notes.sourceId ?? "") ||
    (sourceId !== undefined && notes.sourceId !== sourceId) ||
    !commitPattern.test(notes.sourceCommit ?? "") ||
    notes.sourceCommit !== expectedCommit
  ) {
    throw new Error("Helper release metadata does not match the tagged release commit");
  }
  return { sourceCommit: notes.sourceCommit, sourceId: notes.sourceId };
}

function makeReceipt(release, { version, sourceId }, sourceCommit) {
  const assets = {};
  for (const targetKey of RELEASE_TARGETS) {
    const name = helperArchiveName(version, targetKey);
    assets[targetKey] = { name, sha256: assetDigest(release, name) };
  }
  return {
    schemaVersion: 2,
    version,
    sourceId,
    sourceCommit,
    assets,
  };
}

async function checkDownload(api, name, path, digest) {
  await api.download(name, path);
  if ((await fileDigest(path)) !== digest) {
    throw new Error(`Downloaded asset digest does not match: ${name}`);
  }
}

async function checkReceipt(api, release, { version, sourceId }, sourceCommit, path) {
  const expected = makeReceipt(release, { version, sourceId }, sourceCommit);
  await checkDownload(api, RECEIPT_NAME, path, assetDigest(release, RECEIPT_NAME));
  const receipt = JSON.parse(await readFile(path, "utf8"));
  if (
    receipt.schemaVersion !== 2 ||
    receipt.version !== expected.version ||
    receipt.sourceId !== expected.sourceId ||
    receipt.sourceCommit !== sourceCommit
  ) {
    throw new Error("Helper receipt source does not match this release");
  }
  for (const targetKey of RELEASE_TARGETS) {
    const actual = receipt.assets?.[targetKey];
    if (
      actual?.name !== expected.assets[targetKey].name ||
      actual.sha256 !== expected.assets[targetKey].sha256
    ) {
      throw new Error(`Helper receipt digest does not match the published ${targetKey} archive`);
    }
  }
  return { sourceId: expected.sourceId, assets: expected.assets };
}

async function readZipEntryJson(archivePath, expectedEntryPath) {
  const zipfile = await new Promise((res, rej) => {
    yauzl.open(archivePath, { lazyEntries: true, autoClose: true }, (err, opened) => {
      if (err || !opened) rej(err ?? new Error(`Failed to open ${archivePath}`));
      else res(opened);
    });
  });
  return new Promise((resolveJson, rejectJson) => {
    let found = false;
    zipfile.on("error", rejectJson);
    zipfile.on("end", () => {
      if (!found) rejectJson(new Error(`Missing ${expectedEntryPath} in ${archivePath}`));
    });
    zipfile.on("entry", (entry) => {
      if (entry.fileName !== expectedEntryPath) {
        zipfile.readEntry();
        return;
      }
      found = true;
      zipfile.openReadStream(entry, (err, stream) => {
        if (err || !stream) {
          rejectJson(err ?? new Error(`Cannot read ${expectedEntryPath}`));
          return;
        }
        const chunks = [];
        stream.on("data", (chunk) => chunks.push(chunk));
        stream.on("error", rejectJson);
        stream.on("end", () => {
          try {
            zipfile.close();
            resolveJson(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (parseErr) {
            rejectJson(parseErr);
          }
        });
      });
    });
    zipfile.readEntry();
  });
}

export async function verifyArchiveManifestsBeforePublish(directory, inputs) {
  for (const targetKey of RELEASE_TARGETS) {
    const [platform, arch] = targetKey.split("-");
    const archivePath = join(directory, helperArchiveName(inputs.version, targetKey));
    const manifestEntry =
      platform === "darwin"
        ? "LCode Computer Use.app/Contents/Resources/runtime-manifest.json"
        : "runtime-manifest.json";
    const manifest = await readZipEntryJson(archivePath, manifestEntry);
    const versionMatches =
      platform === "darwin"
        ? manifest.appVersion === inputs.version
        : manifest.helperVersion === inputs.version;
    if (
      manifest.schemaVersion !== 1 ||
      manifest.platform !== platform ||
      manifest.arch !== arch ||
      !versionMatches ||
      manifest.sourceId !== inputs.sourceId
    ) {
      throw new Error(`Archived manifest identity mismatch in ${targetKey}`);
    }
  }
}

export async function publishHelperRelease(api, inputs, sourceCommit, directory) {
  if (!commitPattern.test(sourceCommit) || sourceCommit !== (await api.tagCommit())) {
    throw new Error("Remote Helper tag source commit changed");
  }
  await verifyArchiveManifestsBeforePublish(directory, inputs);
  let release = await api.get();
  if (!release) {
    await api.create(
      JSON.stringify({
        schemaVersion: 2,
        version: inputs.version,
        sourceId: inputs.sourceId,
        sourceCommit,
      }),
    );
    release = await api.get();
  }
  verifyReleaseNotes(release, inputs, sourceCommit);
  const work = await mkdtemp(join(tmpdir(), "lcode-helper-release-"));
  const receiptPath = join(work, RECEIPT_NAME);
  try {
    if (!release.isDraft) {
      await checkReceipt(api, release, inputs, sourceCommit, receiptPath);
      return;
    }
    for (const targetKey of RELEASE_TARGETS) {
      const name = helperArchiveName(inputs.version, targetKey);
      const existing = release.assets.find((asset) => asset.name === name);
      if (existing && existing.state === "uploaded") {
        assetDigest(release, name);
      } else {
        if (existing) {
          await api.deleteAsset?.(name);
          release = await api.get();
        }
        const path = join(directory, name);
        const digest = await fileDigest(path);
        await api.upload(path);
        release = await api.get();
        if (assetDigest(release, name) !== digest) {
          throw new Error(`Upload digest mismatch for ${name}`);
        }
      }
    }
    if (!release.assets.some((asset) => asset.name === RECEIPT_NAME)) {
      await writeFile(
        receiptPath,
        JSON.stringify(makeReceipt(release, inputs, sourceCommit), null, 2) + "\n",
      );
      await api.upload(receiptPath);
      release = await api.get();
    }
    await checkReceipt(api, release, inputs, sourceCommit, receiptPath);
    await api.publish();
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function fetchHelperArchive(api, { version, sourceId }, platform, arch, directory) {
  const normalizedPlatform = normalizeHelperPlatform(platform);
  const targetKey = `${normalizedPlatform}-${arch}`;
  if (!RELEASE_TARGETS.includes(targetKey)) {
    throw new Error(`Unsupported Helper target: ${targetKey}`);
  }
  const release = await api.get();
  if (!release || release.isDraft) {
    throw new Error(`Publish cua-helper-v${version} before packaging LCode`);
  }
  const verifiedNotes = verifyReleaseNotes(release, { version, sourceId }, await api.tagCommit());
  await mkdir(directory, { recursive: true });
  const work = await mkdtemp(join(directory, ".verify-"));
  try {
    const checked = await checkReceipt(
      api,
      release,
      { version, sourceId: verifiedNotes.sourceId },
      verifiedNotes.sourceCommit,
      join(work, RECEIPT_NAME),
    );
    const { name, sha256 } = checked.assets[targetKey];
    const path = resolve(directory, name);
    await checkDownload(api, name, join(work, name), sha256);
    await rename(join(work, name), path);
    return { path, sha256, version, sourceId: checked.sourceId, targetKey };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function githubRelease(repo, tag) {
  const gh = async (...args) => (await run("gh", args)).stdout.trim();
  return {
    tagCommit: () =>
      gh("api", `repos/${repo}/commits/tags/${tag}`, "-H", "Accept: application/vnd.github.sha"),
    async get() {
      try {
        return JSON.parse(
          await gh("release", "view", tag, "--repo", repo, "--json", "isDraft,body,assets"),
        );
      } catch (error) {
        if (/^release not found\s*$/imu.test(error.stderr || "")) return undefined;
        throw error;
      }
    },
    create: (notes) =>
      gh(
        "release",
        "create",
        tag,
        "--repo",
        repo,
        "--verify-tag",
        "--draft",
        "--prerelease",
        "--latest=false",
        "--title",
        `LCode Computer Use ${tag.slice("cua-helper-v".length)}`,
        "--notes",
        notes,
      ),
    upload: (path) => gh("release", "upload", tag, path, "--repo", repo),
    deleteAsset: (name) => gh("release", "delete-asset", tag, name, "--repo", repo, "--yes"),
    download: (name, path) =>
      gh(
        "release",
        "download",
        tag,
        "--repo",
        repo,
        "--pattern",
        name,
        "--output",
        path,
        "--clobber",
      ),
    publish: () => gh("release", "edit", tag, "--repo", repo, "--draft=false", "--latest=false"),
  };
}

async function main(argv) {
  const { readCuaReleaseInputs } = await import("./release-inputs.mjs");
  const inputs = await readCuaReleaseInputs(process.cwd());
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/u.test(repo)) {
    throw new Error("Set GITHUB_REPOSITORY to the Helper repository (owner/repo)");
  }
  const tag = `cua-helper-v${inputs.version}`;
  const api = githubRelease(repo, tag);
  if (argv[0] === "fetch" && argv.length === 4) {
    const [, platform, arch, outputDir] = argv;
    const result = await fetchHelperArchive(api, inputs, platform, arch, outputDir);
    if (process.env.GITHUB_ENV) {
      if (/[\r\n]/u.test(result.path)) throw new Error("Invalid GitHub Actions archive path");
      await appendFile(
        process.env.GITHUB_ENV,
        `LCODE_CUA_HELPER_ARCHIVE=${result.path}\nLCODE_CUA_HELPER_SHA256=${result.sha256}\n`,
      );
    }
    console.log(JSON.stringify(result));
    return;
  }
  if (argv[0] === "publish" && argv.length === 2 && process.env.GITHUB_REF === `refs/tags/${tag}`) {
    const sourceCommit = (await run("git", ["rev-parse", "HEAD"])).stdout.trim();
    await publishHelperRelease(api, inputs, sourceCommit, argv[1]);
    return;
  }
  throw new Error(
    "Usage: fetch <darwin|win32|linux> <arm64|x64> <output-dir>, or publish <dir> from matching Helper tag",
  );
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
