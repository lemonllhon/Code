#!/usr/bin/env node
// Copyright 2026 Lemon (zcode-full). SPDX-License-Identifier: Apache-2.0
// 确定性一键发版预检与构建核验脚本（契约见 specs/github-actions-desktop-release.md）。
import { createHash } from "node:crypto";
import { access, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateThirdPartyNotices } from "./generate-third-party-notices.mjs";
import { writeNoticeArtifacts } from "./notice-artifacts.mjs";
import { execCommand } from "./spawn-command.mjs";
import {
  noticesFileName,
  readReleaseVerifiedNotices,
  repositoryRoot,
} from "./third-party-notices.mjs";
import { verifyReleaseInputs } from "./verify-release-inputs.mjs";

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const DEFAULT_RELEASE_FILES = [
  "package.json",
  "third-party/inventory.json",
  "specs/github-actions-desktop-release.md",
];

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha256LfText = (text) => sha256Hex(Buffer.from(text.replaceAll("\r\n", "\n"), "utf8"));

async function pathExists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function snapshotDirectoryDigests(dirPath) {
  const entries = new Map();
  let sourcemapCount = 0;

  async function walk(currentDir) {
    const names = (await readdir(currentDir)).toSorted((a, b) => a.localeCompare(b, "en"));
    for (const name of names) {
      const fullPath = join(currentDir, name);
      const info = await stat(fullPath);
      if (info.isDirectory()) {
        await walk(fullPath);
      } else if (info.isFile()) {
        const rel = relative(dirPath, fullPath).replaceAll("\\", "/");
        if (rel.endsWith(".map")) sourcemapCount += 1;
        entries.set(rel, sha256Hex(await readFile(fullPath)));
      }
    }
  }

  if (await pathExists(dirPath)) {
    await walk(dirPath);
  }

  const aggregateHasher = createHash("sha256");
  for (const [rel, digest] of entries) {
    aggregateHasher.update(`${rel}:${digest}\n`);
  }

  return {
    aggregateSha256: aggregateHasher.digest("hex"),
    entries,
    fileCount: entries.size,
    sourcemapCount,
  };
}

export function diffDirectorySnapshots(first, second) {
  const onlyFirst = [];
  const onlySecond = [];
  const changed = [];

  for (const [rel, digest] of first.entries) {
    if (!second.entries.has(rel)) onlyFirst.push(rel);
    else if (second.entries.get(rel) !== digest) changed.push(rel);
  }
  for (const rel of second.entries.keys()) {
    if (!first.entries.has(rel)) onlySecond.push(rel);
  }
  return {
    changed,
    changedCount: changed.length,
    identical: onlyFirst.length === 0 && onlySecond.length === 0 && changed.length === 0,
    onlyFirst,
    onlyFirstCount: onlyFirst.length,
    onlySecond,
    onlySecondCount: onlySecond.length,
  };
}

async function syncInventoryForPackageJson({ fullNotices, generateNotices, root }) {
  if (fullNotices) {
    await generateNotices(root);
    await readReleaseVerifiedNotices(root);
    return "full-notices";
  }

  const inventoryPath = resolve(root, "third-party/inventory.json");
  const noticesPath = resolve(root, noticesFileName);
  const pkgPath = resolve(root, "package.json");
  const [rawInventory, noticesBytes, rawPkg] = await Promise.all([
    readFile(inventoryPath, "utf8"),
    readFile(noticesPath),
    readFile(pkgPath, "utf8"),
  ]);
  const inventory = JSON.parse(rawInventory);
  if (
    inventory?.inputs &&
    typeof inventory.inputs === "object" &&
    "package.json" in inventory.inputs
  ) {
    const candidate = {
      ...inventory,
      inputs: {
        ...inventory.inputs,
        "package.json": sha256LfText(rawPkg),
      },
    };
    const candidateJson = `${JSON.stringify(candidate, null, 2)}\n`;
    try {
      await readReleaseVerifiedNotices(root, {
        async readFile(targetPath, encoding) {
          if (resolve(targetPath) === inventoryPath) {
            return encoding === "utf8" ? candidateJson : Buffer.from(candidateJson, "utf8");
          }
          return encoding ? readFile(targetPath, encoding) : readFile(targetPath);
        },
      });
      await writeNoticeArtifacts({ inventory: candidate, notices: noticesBytes, root });
      return "incremental-package-manifest";
    } catch {
      // 其他受控第三方输入发生实质变更时自动升级为全量重生成，绝不掩盖真实差异。
    }
  }

  await generateNotices(root);
  await readReleaseVerifiedNotices(root);
  return "full-notices-fallback";
}

export function parsePrepareReleaseArgs(argv) {
  const options = {
    files: [...DEFAULT_RELEASE_FILES],
    format: false,
    freshness: true,
    fullNotices: false,
    mobileWeb: false,
    stage: false,
    version: undefined,
  };
  for (const arg of argv) {
    if (arg.startsWith("--version=")) {
      options.version = arg.slice("--version=".length).trim();
    } else if (arg.startsWith("--files=")) {
      options.files = arg
        .slice("--files=".length)
        .split(",")
        .map((item) => item.trim().replaceAll("\\", "/"))
        .filter(Boolean);
    } else if (arg === "--full-notices") {
      options.fullNotices = true;
    } else if (arg === "--format") {
      options.format = true;
    } else if (arg === "--stage") {
      options.stage = true;
    } else if (arg === "--no-freshness") {
      options.freshness = false;
    } else if (arg === "--mobile-web") {
      options.mobileWeb = true;
    } else {
      throw new Error(
        "Usage: node scripts/prepare-release.mjs [--version=X.Y.Z] [--full-notices] [--files=a,b] [--format] [--stage] [--no-freshness] [--mobile-web]",
      );
    }
  }
  if (options.version !== undefined && !SEMVER_PATTERN.test(options.version)) {
    throw new Error(`Invalid semantic version: ${JSON.stringify(options.version)}`);
  }
  for (const file of options.files) {
    if (posix.isAbsolute(file) || file.split("/").includes("..")) {
      throw new Error(`Release file must stay inside repository root: ${JSON.stringify(file)}`);
    }
  }
  return options;
}

export async function prepareRelease({
  buildMobileWebCommand,
  checkFormat = true,
  files = DEFAULT_RELEASE_FILES,
  format = false,
  freshness = true,
  fullNotices = false,
  generateNotices = generateThirdPartyNotices,
  mobileWeb = false,
  root = repositoryRoot,
  runExec = execCommand,
  stage = false,
  version,
} = {}) {
  const resolvedRoot = resolve(root);
  const stages = [];

  if (freshness) {
    await runExec(
      process.execPath,
      [resolve(resolvedRoot, "scripts/check-workspace-freshness.mjs"), "--no-fetch"],
      { cwd: resolvedRoot, maxBuffer: 8 * 1024 * 1024 },
    );
    stages.push({ name: "freshness", status: "passed" });
  }

  const pkgPath = resolve(resolvedRoot, "package.json");
  const pkgJson = JSON.parse(await readFile(pkgPath, "utf8"));
  const previousVersion = pkgJson.version;
  let effectiveVersion = previousVersion;
  if (version !== undefined) {
    if (!SEMVER_PATTERN.test(version)) {
      throw new Error(`Invalid semantic version: ${JSON.stringify(version)}`);
    }
    if (pkgJson.version !== version) {
      pkgJson.version = version;
      await writeFile(pkgPath, `${JSON.stringify(pkgJson, null, 2)}\n`, "utf8");
    }
    effectiveVersion = version;
    stages.push({
      details: { previousVersion, version: effectiveVersion },
      name: "version-bump",
      status: "passed",
    });
  }

  let inventorySyncMode = "verified-existing";
  if (version !== undefined || fullNotices) {
    inventorySyncMode = await syncInventoryForPackageJson({
      fullNotices,
      generateNotices,
      root: resolvedRoot,
    });
    stages.push({
      details: { mode: inventorySyncMode },
      name: "inventory-sync",
      status: "passed",
    });
  } else {
    await readReleaseVerifiedNotices(resolvedRoot);
    stages.push({
      details: { mode: inventorySyncMode },
      name: "inventory-verify",
      status: "passed",
    });
  }

  const existingFiles = [];
  for (const relFile of files) {
    if (await pathExists(resolve(resolvedRoot, relFile))) {
      existingFiles.push(relFile);
    }
  }

  if (checkFormat && existingFiles.length > 0) {
    if (format) {
      await runExec("pnpm", ["exec", "oxfmt", ...existingFiles], {
        cwd: resolvedRoot,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (existingFiles.includes("package.json") && (version !== undefined || fullNotices)) {
        inventorySyncMode = await syncInventoryForPackageJson({
          fullNotices: false,
          generateNotices,
          root: resolvedRoot,
        });
      }
    }
    await runExec("pnpm", ["exec", "oxfmt", "--check", ...existingFiles], {
      cwd: resolvedRoot,
      maxBuffer: 16 * 1024 * 1024,
    });
    stages.push({
      details: { files: existingFiles },
      name: "format-check",
      status: "passed",
    });
  }

  let stagedFiles = [];
  let verifyIndex;
  if (stage) {
    const filesToStage = [
      ...new Set([
        ...existingFiles,
        ...(inventorySyncMode.startsWith("full-notices") ? [noticesFileName] : []),
      ]),
    ];
    await runExec("git", ["add", "--", ...filesToStage], {
      cwd: resolvedRoot,
      maxBuffer: 8 * 1024 * 1024,
    });
    stagedFiles = filesToStage;
    verifyIndex = await verifyReleaseInputs({ root: resolvedRoot, source: "index" });
    stages.push({
      details: { stagedFiles, verifyIndex },
      name: "verify-index",
      status: "passed",
    });
  }

  let mobileWebReport;
  if (mobileWeb) {
    const runBuild =
      buildMobileWebCommand ??
      (() =>
        runExec(process.execPath, [resolve(resolvedRoot, "scripts/build-mobile-web.mjs")], {
          cwd: resolvedRoot,
          env: {
            ...process.env,
            LCODE_ENV: "production",
            NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=8192",
          },
          maxBuffer: 32 * 1024 * 1024,
        }));
    const publicDir = resolve(resolvedRoot, "cfworker-remote/public");
    await runBuild();
    const pass1 = await snapshotDirectoryDigests(publicDir);
    await runBuild();
    const pass2 = await snapshotDirectoryDigests(publicDir);
    const diff = diffDirectorySnapshots(pass1, pass2);
    if (pass2.fileCount === 0) {
      throw new Error("Mobile web assembly produced zero files in cfworker-remote/public");
    }
    if (pass2.sourcemapCount > 0) {
      throw new Error(
        `Mobile web production build leaked ${pass2.sourcemapCount} sourcemap (.map) file(s)`,
      );
    }
    if (!diff.identical) {
      throw new Error(
        `Mobile web build is non-deterministic: changed=${diff.changedCount}, onlyFirst=${diff.onlyFirstCount}, onlySecond=${diff.onlySecondCount}`,
      );
    }

    const cfworkerDir = resolve(resolvedRoot, "cfworker-remote");
    if (await pathExists(resolve(cfworkerDir, "package.json"))) {
      await runExec("npm", ["--prefix", cfworkerDir, "run", "typecheck"], {
        cwd: resolvedRoot,
        maxBuffer: 16 * 1024 * 1024,
      });
      await runExec("npm", ["--prefix", cfworkerDir, "test"], {
        cwd: resolvedRoot,
        maxBuffer: 16 * 1024 * 1024,
      });
    }
    mobileWebReport = {
      aggregateSha256: pass2.aggregateSha256,
      deterministic: true,
      fileCount: pass2.fileCount,
      sourcemapCount: pass2.sourcemapCount,
    };
    stages.push({
      details: mobileWebReport,
      name: "mobile-web",
      status: "passed",
    });
  }

  return {
    inventorySyncMode,
    mobileWeb: mobileWebReport,
    ok: true,
    previousVersion,
    stagedFiles,
    stages,
    verifyIndex,
    version: effectiveVersion,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const parsed = parsePrepareReleaseArgs(process.argv.slice(2));
    const report = await prepareRelease(parsed);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
