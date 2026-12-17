#!/usr/bin/env node
// Copyright 2026 Lemon (zcode-full). SPDX-License-Identifier: Apache-2.0
// 构建并校验确定性自建 Docker 远控网关发行包（契约见 specs/self-hosted-remote-relay.md）。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { build as esbuild } from "esbuild";
import { packSourceAsDeterministicTarGzip } from "./deterministic-tar-archive.mjs";
import { stageThirdPartyNotices } from "./third-party-notices.mjs";

const unzip = promisify(gunzip);
const repoRoot = resolve(import.meta.dirname, "..");
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const HEX_SHA256_PATTERN = /^[a-f0-9]{64}$/u;

export const REMOTE_RELAY_MANIFEST_FILENAME = "lcode-remote-relay-manifest.json";
export const REQUIRED_RELAY_ARCHIVE_MEMBERS = [
  "bundle-meta.json",
  "THIRD-PARTY-NOTICES.md",
  "Dockerfile",
  "docker-compose.yml",
  ".env.example",
  "install.sh",
  "server/relay-bootstrap.cjs",
  "server/relay-server.cjs",
  "public/index.html",
  "public/relay-root.html",
  "public/relay-root-entry.js",
];

const RELAY_ROOT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LCode Remote Relay</title>
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #111315; color: #eceff1; padding: 24px; }
    .card { max-width: 440px; width: 100%; border: 1px solid #282c30; border-radius: 12px; background: #171a1d; padding: 24px; box-sizing: border-box; }
    .badge { display: inline-block; font-size: 12px; padding: 3px 8px; border-radius: 999px; background: rgba(46, 160, 67, 0.16); color: #56d364; margin-bottom: 12px; }
    h1 { font-size: 18px; margin: 0 0 8px; font-weight: 600; }
    p { font-size: 14px; line-height: 1.6; color: #9ea7b0; margin: 0; }
  </style>
</head>
<body>
  <main class="card" data-lcode-relay-root="true">
    <span class="badge">Relay Online</span>
    <h1>LCode 自建远程控制网关已就绪</h1>
    <p>请在 LCode 桌面端「设置 → 远程控制」配置本服务域名与接入 Key，随后用手机浏览器或 LLink 扫描桌面二维码接入工作区。</p>
  </main>
  <script type="module" src="/relay-root-entry.js"></script>
</body>
</html>
`;

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function remoteRelayBundleFileName(version) {
  return `lcode-remote-relay-v${version}.tar.gz`;
}

function assertVersion(version) {
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    throw new Error(`Invalid remote relay release version: ${String(version)}`);
  }
}

async function computeDirectoryAggregateSha256(dirPath) {
  const entries = [];
  async function walk(current) {
    const names = (await readdir(current)).toSorted((a, b) => a.localeCompare(b, "en"));
    for (const name of names) {
      const full = join(current, name);
      const info = await lstat(full);
      if (info.isDirectory()) {
        await walk(full);
      } else if (info.isFile()) {
        const rel = relative(dirPath, full).replaceAll("\\", "/");
        entries.push(`${rel}:${sha256Hex(await readFile(full))}`);
      }
    }
  }
  await walk(dirPath);
  return sha256Hex(Buffer.from(`${entries.join("\n")}\n`, "utf8"));
}

async function buildProductionWebDist() {
  const webDir = resolve(repoRoot, "packages", "web");
  const viteCandidates = [
    resolve(webDir, "node_modules", "vite", "bin", "vite.js"),
    resolve(repoRoot, "node_modules", "vite", "bin", "vite.js"),
  ];
  let viteEntry;
  for (const candidate of viteCandidates) {
    try {
      await access(candidate);
      viteEntry = candidate;
      break;
    } catch {
      // 尝试根提升目录
    }
  }
  if (!viteEntry) {
    throw new Error("Vite binary not found; run pnpm install first");
  }
  const outDir = await mkdtemp(join(tmpdir(), "lcode-relay-web-dist-"));
  await new Promise((resolveBuild, rejectBuild) => {
    const child = spawn(
      process.execPath,
      [viteEntry, "build", "--base=./", "--outDir", outDir, "--emptyOutDir"],
      {
        cwd: webDir,
        stdio: "inherit",
        env: { ...process.env, LCODE_ENV: "production" },
        windowsHide: true,
      },
    );
    child.on("error", rejectBuild);
    child.on("exit", (code, signal) => {
      if (code === 0) resolveBuild();
      else rejectBuild(new Error(`Vite mobile web build failed: code=${code} signal=${signal}`));
    });
  });
  return outDir;
}

async function bundleNodeCjsEntry(entryRelativePath, outfilePath) {
  await esbuild({
    entryPoints: [resolve(repoRoot, entryRelativePath)],
    bundle: true,
    outfile: outfilePath,
    platform: "node",
    format: "cjs",
    target: "node24",
    banner: {
      js: 'var __import_meta_url = require("node:url").pathToFileURL(__filename).href; var __import_meta_dirname = __dirname;',
    },
    define: {
      "import.meta.url": "__import_meta_url",
      "import.meta.dirname": "__import_meta_dirname",
    },
    logLevel: "silent",
  });
}

export async function stageRemoteRelayReleaseAssets({
  version,
  outputDir,
  webDistDir,
  includeNotices = true,
}) {
  assertVersion(version);
  const resolvedOutputDir = resolve(outputDir);
  const stagingRoot = await mkdtemp(join(tmpdir(), "lcode-remote-relay-stage-"));
  let generatedWebDir = null;

  try {
    const bundleRoot = join(stagingRoot, "bundle");
    const serverOutDir = join(bundleRoot, "server");
    const publicOutDir = join(bundleRoot, "public");
    await mkdir(serverOutDir, { recursive: true });
    await mkdir(publicOutDir, { recursive: true });

    const effectiveWebDist = webDistDir
      ? resolve(webDistDir)
      : (generatedWebDir = await buildProductionWebDist());

    await cp(effectiveWebDist, publicOutDir, {
      recursive: true,
      filter: (source) => !source.endsWith(".map"),
    });
    await writeFile(join(publicOutDir, "relay-root.html"), RELAY_ROOT_HTML, "utf8");
    await esbuild({
      entryPoints: [
        resolve(repoRoot, "packages/web/src/features/remote-pairing/rootRecoveryEntry.ts"),
      ],
      bundle: true,
      format: "esm",
      platform: "browser",
      minify: true,
      outfile: join(publicOutDir, "relay-root-entry.js"),
      logLevel: "silent",
    });

    await bundleNodeCjsEntry(
      "packages/server/src/remote-relay/relayBootstrapCli.ts",
      join(serverOutDir, "relay-bootstrap.cjs"),
    );
    await bundleNodeCjsEntry(
      "packages/server/src/remote-relay/relayServerCli.ts",
      join(serverOutDir, "relay-server.cjs"),
    );

    const dockerTemplateDir = resolve(repoRoot, "docker", "remote-relay");
    for (const name of [
      "Dockerfile",
      "docker-compose.yml",
      ".env.example",
      "install.sh",
      "README.md",
    ]) {
      const text = (await readFile(join(dockerTemplateDir, name), "utf8")).replaceAll("\r\n", "\n");
      await writeFile(join(bundleRoot, name), text, "utf8");
    }

    if (includeNotices) {
      await stageThirdPartyNotices(bundleRoot);
    } else {
      await writeFile(
        join(bundleRoot, "THIRD-PARTY-NOTICES.md"),
        "# Third-Party Notices\n",
        "utf8",
      );
    }

    const serverRuntimeSha256 = sha256Hex(await readFile(join(serverOutDir, "relay-server.cjs")));
    const webAssetsSha256 = await computeDirectoryAggregateSha256(publicOutDir);
    const meta = {
      schemaVersion: 1,
      version,
      proto: 1,
      serverRuntimeSha256,
      webAssetsSha256,
    };
    await writeFile(
      join(bundleRoot, "bundle-meta.json"),
      `${JSON.stringify(meta, null, 2)}\n`,
      "utf8",
    );

    await mkdir(resolvedOutputDir, { recursive: true });
    const bundleFileName = remoteRelayBundleFileName(version);
    const archivePath = join(resolvedOutputDir, bundleFileName);
    packSourceAsDeterministicTarGzip(bundleRoot, archivePath, {
      executablePaths: ["install.sh"],
    });
    const archiveBytes = await readFile(archivePath);
    const bundleSha256 = sha256Hex(archiveBytes);
    const manifest = {
      ...meta,
      bundleFileName,
      bundleSha256,
      bundleSize: archiveBytes.byteLength,
    };
    await writeFile(
      join(resolvedOutputDir, REMOTE_RELAY_MANIFEST_FILENAME),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );

    return verifyRemoteRelayReleaseAssets({ version, directory: resolvedOutputDir });
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
    if (generatedWebDir) {
      await rm(generatedWebDir, { recursive: true, force: true });
    }
  }
}

export async function verifyRemoteRelayReleaseAssets({ version, directory }) {
  assertVersion(version);
  const manifestPath = join(directory, REMOTE_RELAY_MANIFEST_FILENAME);
  const manifestInfo = await lstat(manifestPath).catch(() => null);
  if (!manifestInfo?.isFile() || manifestInfo.size === 0) {
    throw new Error(`Missing remote relay manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const expectedBundleName = remoteRelayBundleFileName(version);
  if (
    manifest.schemaVersion !== 1 ||
    manifest.version !== version ||
    manifest.proto !== 1 ||
    manifest.bundleFileName !== expectedBundleName ||
    !HEX_SHA256_PATTERN.test(manifest.bundleSha256 ?? "") ||
    !HEX_SHA256_PATTERN.test(manifest.serverRuntimeSha256 ?? "") ||
    !HEX_SHA256_PATTERN.test(manifest.webAssetsSha256 ?? "") ||
    typeof manifest.bundleSize !== "number" ||
    manifest.bundleSize <= 0
  ) {
    throw new Error(`Invalid remote relay manifest fields for ${version}`);
  }

  const archivePath = join(directory, manifest.bundleFileName);
  const archiveInfo = await lstat(archivePath).catch(() => null);
  if (!archiveInfo?.isFile()) {
    throw new Error(`Missing remote relay archive: ${archivePath}`);
  }
  const bytes = await readFile(archivePath);
  if (bytes.byteLength !== manifest.bundleSize) {
    throw new Error(`Remote relay archive size mismatch: ${archivePath}`);
  }
  if (sha256Hex(bytes) !== manifest.bundleSha256) {
    throw new Error(`Remote relay archive SHA-256 mismatch: ${archivePath}`);
  }

  const tar = await unzip(bytes);
  const members = new Map();
  for (let offset = 0; offset < tar.length; ) {
    const header = tar.subarray(offset, offset + 512);
    if (header.length !== 512) throw new Error(`Truncated remote relay archive: ${archivePath}`);
    if (header.every((byte) => byte === 0)) break;
    const text = (start, end) =>
      header.subarray(start, end).toString("utf8").replace(/\0.*$/su, "");
    const name = [text(345, 500), text(0, 100)].filter(Boolean).join("/").replace(/\/$/u, "");
    if (
      !name ||
      name.startsWith("/") ||
      name.includes("\\") ||
      /^[A-Za-z]:/u.test(name) ||
      name.split("/").includes("..")
    ) {
      throw new Error(`Unsafe member path in remote relay archive: ${name}`);
    }
    const size = Number.parseInt(text(124, 136).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) {
      throw new Error(`Invalid tar member size in remote relay archive: ${name}`);
    }
    const typeFlag = header[156];
    if (typeFlag !== 0 && typeFlag !== 48 && typeFlag !== 53) {
      throw new Error(`Disallowed tar member type ${typeFlag} in remote relay archive: ${name}`);
    }
    if ((typeFlag === 0 || typeFlag === 48) && size > 0) {
      members.set(name, tar.subarray(offset + 512, offset + 512 + size));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }

  for (const required of REQUIRED_RELAY_ARCHIVE_MEMBERS) {
    if (!members.has(required)) {
      throw new Error(`Remote relay archive missing required member: ${required}`);
    }
  }
  if ([...members.keys()].some((name) => name.endsWith(".map"))) {
    throw new Error("Remote relay archive must not leak sourcemap (.map) files");
  }
  const serverSha = sha256Hex(members.get("server/relay-server.cjs"));
  if (serverSha !== manifest.serverRuntimeSha256) {
    throw new Error("Remote relay serverRuntimeSha256 mismatch inside archive");
  }

  return [REMOTE_RELAY_MANIFEST_FILENAME, manifest.bundleFileName];
}

async function main() {
  const pkg = JSON.parse(await readFile(resolve(repoRoot, "package.json"), "utf8"));
  const version = process.argv[2]?.trim() || pkg.version;
  const outputDir =
    process.argv[3]?.trim() || resolve(repoRoot, "packages/desktop/dist/remote-release-assets");
  const staged = await stageRemoteRelayReleaseAssets({
    version,
    outputDir: resolve(dirname(resolve(outputDir)), resolve(outputDir)),
  });
  console.log(`Staged self-hosted remote relay (${version}): ${staged.join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
