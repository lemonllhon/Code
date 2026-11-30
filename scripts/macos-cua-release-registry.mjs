import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const architectures = ["arm64", "x64"];
const receiptName = "macos-cua-helper-release.json";
const commitPattern = /^[0-9a-f]{40}$/u;
const archiveName = (version, arch) => `LCode-Computer-Use-${version}-darwin-${arch}.zip`;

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

function releaseSource(release, { version, sourceId }, expectedCommit) {
  const notes = JSON.parse(release.body);
  if (
    notes.schemaVersion !== 1 ||
    notes.version !== version ||
    notes.sourceId !== sourceId ||
    !commitPattern.test(notes.sourceCommit) ||
    notes.sourceCommit !== expectedCommit
  ) {
    throw new Error("Helper release source does not match this checkout");
  }
  return notes.sourceCommit;
}

function makeReceipt(release, inputs, sourceCommit) {
  const assets = {};
  for (const arch of architectures) {
    const name = archiveName(inputs.version, arch);
    assets[arch] = { name, sha256: assetDigest(release, name) };
  }
  return {
    schemaVersion: 1,
    version: inputs.version,
    sourceId: inputs.sourceId,
    sourceCommit,
    assets,
  };
}

async function checkDownload(api, name, path, digest) {
  await api.download(name, path);
  if ((await fileDigest(path)) !== digest)
    throw new Error(`Downloaded asset digest does not match: ${name}`);
}

async function checkReceipt(api, release, inputs, sourceCommit, path) {
  const expected = makeReceipt(release, inputs, sourceCommit);
  await checkDownload(api, receiptName, path, assetDigest(release, receiptName));
  const receipt = JSON.parse(await readFile(path, "utf8"));
  if (
    receipt.schemaVersion !== 1 ||
    receipt.version !== expected.version ||
    receipt.sourceId !== expected.sourceId ||
    receipt.sourceCommit !== sourceCommit
  ) {
    throw new Error("Helper receipt source does not match this release");
  }
  for (const arch of architectures) {
    const actual = receipt.assets?.[arch];
    if (
      actual?.name !== expected.assets[arch].name ||
      actual.sha256 !== expected.assets[arch].sha256
    ) {
      throw new Error(`Helper receipt digest does not match the published ${arch} archive`);
    }
  }
  return expected.assets;
}

export async function publishHelperRelease(api, inputs, sourceCommit, directory) {
  if (!commitPattern.test(sourceCommit) || sourceCommit !== (await api.tagCommit()))
    throw new Error("Remote Helper tag source commit changed");
  let release = await api.get();
  if (!release) {
    await api.create(
      JSON.stringify({
        schemaVersion: 1,
        version: inputs.version,
        sourceId: inputs.sourceId,
        sourceCommit,
      }),
    );
    release = await api.get();
  }
  releaseSource(release, inputs, sourceCommit);
  const work = await mkdtemp(join(tmpdir(), "lcode-helper-release-"));
  const receiptPath = join(work, receiptName);
  try {
    if (!release.isDraft) {
      await checkReceipt(api, release, inputs, sourceCommit, receiptPath);
      return;
    }
    // 重试保留草稿中已经上传的签名归档；重新构建可能产生不同签名字节。
    // 修复：若前次上传中断在草稿里留下 state !== "uploaded"（如 "starter"）的残缺资产，
    // 先删除残缺资产再重新上传，避免重试永久卡死。
    for (const arch of architectures) {
      const name = archiveName(inputs.version, arch);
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
        if (assetDigest(release, name) !== digest)
          throw new Error(`Upload digest mismatch for ${name}`);
      }
    }
    if (!release.assets.some((asset) => asset.name === receiptName)) {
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

export async function fetchHelperArchive(api, inputs, arch, directory) {
  if (!architectures.includes(arch)) throw new Error(`Unsupported macOS architecture: ${arch}`);
  const release = await api.get();
  if (!release || release.isDraft)
    throw new Error(`Publish cua-helper-v${inputs.version} before packaging LCode`);
  const sourceCommit = releaseSource(release, inputs, await api.tagCommit());
  await mkdir(directory, { recursive: true });
  const work = await mkdtemp(join(directory, ".verify-"));
  try {
    const assets = await checkReceipt(api, release, inputs, sourceCommit, join(work, receiptName));
    const { name, sha256 } = assets[arch];
    const path = resolve(directory, name);
    await checkDownload(api, name, join(work, name), sha256);
    await rename(join(work, name), path);
    return { path, sha256 };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

function githubRelease(repo, tag) {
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
    // --clobber 仅用于临时下载目标；发布端始终用不覆盖的 upload。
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

async function main([action, arg, outputDir]) {
  const { readMacCuaReleaseInputs } =
    await import("../packages/desktop/scripts/macos-cua-release-inputs.mjs");
  const inputs = await readMacCuaReleaseInputs(process.cwd());
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/u.test(repo))
    throw new Error("Set GITHUB_REPOSITORY to the Helper source repository (owner/repo)");
  const tag = `cua-helper-v${inputs.version}`;
  const api = githubRelease(repo, tag);
  if (action === "fetch" && arg && outputDir) {
    const { path, sha256 } = await fetchHelperArchive(api, inputs, arg, outputDir);
    if (process.env.GITHUB_ENV) {
      if (/[\r\n]/u.test(path)) throw new Error("Invalid GitHub Actions archive path");
      await appendFile(
        process.env.GITHUB_ENV,
        `LCODE_CUA_MAC_HELPER_ARCHIVE=${path}\nLCODE_CUA_MAC_HELPER_SHA256=${sha256}\n`,
      );
    }
    console.log(JSON.stringify({ path, sha256 }));
    return;
  }
  if (action === "publish" && arg && !outputDir && process.env.GITHUB_REF === `refs/tags/${tag}`) {
    const sourceCommit = (await run("git", ["rev-parse", "HEAD"])).stdout.trim();
    await publishHelperRelease(api, inputs, sourceCommit, arg);
    return;
  }
  throw new Error(
    "Usage: fetch <arm64|x64> <output-directory>, or publish <directory> from the matching Helper tag",
  );
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
