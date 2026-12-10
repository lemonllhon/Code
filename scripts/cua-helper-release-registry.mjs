import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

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
const versionPattern = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u;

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

export async function readPinnedCuaHelperReleaseConfig(root = resolve(import.meta.dirname, "..")) {
  const configPath = resolve(root, "packages/desktop/resources/cua-helper-release.json");
  const parsed = JSON.parse(await readFile(configPath, "utf8"));
  if (!parsed || typeof parsed.version !== "string" || !versionPattern.test(parsed.version)) {
    throw new Error(
      "Expected a numeric semver version in packages/desktop/resources/cua-helper-release.json",
    );
  }
  return { version: parsed.version };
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

function verifyReleaseNotes(release, { version }, expectedCommit) {
  const notes = JSON.parse(release.body);
  if (
    notes.schemaVersion !== 2 ||
    notes.version !== version ||
    !sha256Pattern.test(notes.sourceId ?? "") ||
    !commitPattern.test(notes.sourceCommit ?? "") ||
    notes.sourceCommit !== expectedCommit
  ) {
    throw new Error("Helper release metadata does not match the tagged release commit");
  }
  return { sourceCommit: notes.sourceCommit, sourceId: notes.sourceId };
}

function expectedAssetsForRelease(release, version) {
  const assets = {};
  for (const targetKey of RELEASE_TARGETS) {
    const name = helperArchiveName(version, targetKey);
    assets[targetKey] = { name, sha256: assetDigest(release, name) };
  }
  return assets;
}

async function checkDownload(api, name, path, digest) {
  await api.download(name, path);
  if ((await fileDigest(path)) !== digest) {
    throw new Error(`Downloaded asset digest does not match: ${name}`);
  }
}

async function verifyPublishedReceipt(api, release, { version, sourceId, sourceCommit }, path) {
  const expectedAssets = expectedAssetsForRelease(release, version);
  await checkDownload(api, RECEIPT_NAME, path, assetDigest(release, RECEIPT_NAME));
  const receipt = JSON.parse(await readFile(path, "utf8"));
  if (
    receipt.schemaVersion !== 2 ||
    receipt.version !== version ||
    receipt.sourceId !== sourceId ||
    receipt.sourceCommit !== sourceCommit
  ) {
    throw new Error("Helper receipt metadata does not match this release");
  }
  for (const targetKey of RELEASE_TARGETS) {
    const actual = receipt.assets?.[targetKey];
    if (
      actual?.name !== expectedAssets[targetKey].name ||
      actual.sha256 !== expectedAssets[targetKey].sha256
    ) {
      throw new Error(`Helper receipt digest does not match the published ${targetKey} archive`);
    }
  }
  return expectedAssets;
}

export async function fetchHelperArchive(api, { version }, platform, arch, directory) {
  if (!versionPattern.test(version ?? "")) {
    throw new Error(`Invalid Helper release version: ${String(version)}`);
  }
  const normalizedPlatform = normalizeHelperPlatform(platform);
  const targetKey = `${normalizedPlatform}-${arch}`;
  if (!RELEASE_TARGETS.includes(targetKey)) {
    throw new Error(`Unsupported Helper target: ${targetKey}`);
  }
  const release = await api.get();
  if (!release || release.isDraft) {
    throw new Error(`Publish cua-helper-v${version} before packaging LCode`);
  }
  const { sourceCommit, sourceId } = verifyReleaseNotes(
    release,
    { version },
    await api.tagCommit(),
  );
  await mkdir(directory, { recursive: true });
  const work = await mkdtemp(join(directory, ".verify-"));
  try {
    const assets = await verifyPublishedReceipt(
      api,
      release,
      { version, sourceId, sourceCommit },
      join(work, RECEIPT_NAME),
    );
    const { name, sha256 } = assets[targetKey];
    const outputPath = resolve(directory, name);
    await checkDownload(api, name, join(work, name), sha256);
    await rename(join(work, name), outputPath);
    return { path: outputPath, sha256, version, sourceId, targetKey };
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
  };
}

async function main([action, platform, arch, outputDir, ...extra]) {
  if (action !== "fetch" || !platform || !arch || !outputDir || extra.length > 0) {
    throw new Error(
      "Usage: cua-helper-release-registry.mjs fetch <darwin|mac|win32|win|linux> <arm64|x64> <output-directory>",
    );
  }
  const { version } = await readPinnedCuaHelperReleaseConfig(process.cwd());
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/u.test(repo)) {
    throw new Error("Set GITHUB_REPOSITORY to the Helper release repository (owner/repo)");
  }
  const tag = `cua-helper-v${version}`;
  const result = await fetchHelperArchive(
    githubRelease(repo, tag),
    { version },
    platform,
    arch,
    outputDir,
  );
  if (process.env.GITHUB_ENV) {
    if (/[\r\n]/u.test(result.path)) throw new Error("Invalid GitHub Actions archive path");
    const lines = [
      `LCODE_CUA_HELPER_ARCHIVE=${result.path}`,
      `LCODE_CUA_HELPER_SHA256=${result.sha256}`,
    ];
    if (result.targetKey.startsWith("darwin-")) {
      lines.push(
        `LCODE_CUA_MAC_HELPER_ARCHIVE=${result.path}`,
        `LCODE_CUA_MAC_HELPER_SHA256=${result.sha256}`,
      );
    }
    await appendFile(process.env.GITHUB_ENV, `${lines.join("\n")}\n`);
  }
  console.log(JSON.stringify(result));
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
