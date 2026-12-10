import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  fetchHelperArchive,
  githubRelease,
  helperArchiveName,
  normalizeHelperPlatform,
} from "../../../scripts/cua-helper-release-registry.mjs";
import { runCommand } from "../../../scripts/spawn-command.mjs";
import { hashFileSha256 } from "./cua-release-node-archive.mjs";

const exec = promisify(execFile);
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;

function resolveCacheDirectory(env, version, targetKey) {
  const baseHome = env.LCODE_HOME?.trim() || join(homedir(), ".lcode");
  return join(baseHome, "cache", "cua-helper", version, targetKey);
}

async function detectGithubRepository(workspaceRoot, env) {
  if (env.GITHUB_REPOSITORY && /^[\w.-]+\/[\w.-]+$/u.test(env.GITHUB_REPOSITORY.trim())) {
    return env.GITHUB_REPOSITORY.trim();
  }
  try {
    const { stdout } = await exec("git", ["remote", "get-url", "origin"], { cwd: workspaceRoot });
    const match = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\s*$/iu.exec(stdout.trim());
    return match?.[1];
  } catch {
    return undefined;
  }
}

async function resolveLocalHelperGitRef(workspaceRoot, version) {
  for (const candidate of [`refs/tags/cua-helper-v${version}`, "refs/heads/cua-helper"]) {
    try {
      await exec("git", ["rev-parse", "--verify", "--quiet", candidate], { cwd: workspaceRoot });
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

async function buildArchiveFromHelperSourceDir(helperRoot, platform, arch, outputDir, env) {
  const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  if (!existsSync(join(helperRoot, "node_modules"))) {
    runCommand(pnpmCmd, ["install", "--ignore-scripts", "--prefer-offline"], {
      cwd: helperRoot,
      env,
    });
  }
  runCommand(
    process.execPath,
    [join(helperRoot, "scripts/release-artifact.mjs"), "build", platform, arch, outputDir],
    {
      cwd: helperRoot,
      env: { ...env, GITHUB_ACTIONS: "false" },
    },
  );
}

async function buildArchiveFromLocalFallback({
  workspaceRoot,
  version,
  platform,
  arch,
  cacheDir,
  archiveName,
  env,
}) {
  const devRoot = env.LCODE_CUA_DEV_ROOT?.trim();
  const scratch = await mkdtemp(join(tmpdir(), "lcode-cua-local-build-"));
  try {
    const buildOut = join(scratch, "out");
    await mkdir(buildOut, { recursive: true });
    if (devRoot) {
      await buildArchiveFromHelperSourceDir(resolve(devRoot), platform, arch, buildOut, env);
    } else {
      const ref = await resolveLocalHelperGitRef(workspaceRoot, version);
      if (!ref) return undefined;
      const wtDir = join(scratch, "wt");
      await exec("git", ["worktree", "add", "--detach", wtDir, ref], { cwd: workspaceRoot });
      try {
        await buildArchiveFromHelperSourceDir(wtDir, platform, arch, buildOut, env);
      } finally {
        await exec("git", ["worktree", "remove", "--force", wtDir], {
          cwd: workspaceRoot,
        }).catch(() => undefined);
      }
    }

    const builtArchive = join(buildOut, archiveName);
    if (!existsSync(builtArchive)) return undefined;
    const sha256 = await hashFileSha256(builtArchive);
    await mkdir(cacheDir, { recursive: true });
    const cachedArchive = join(cacheDir, archiveName);
    await copyFile(builtArchive, cachedArchive);
    await writeFile(`${cachedArchive}.sha256`, `${sha256}\n`, "utf8");
    return { archive: cachedArchive, sha256, origin: devRoot ? "dev-root" : "local-branch" };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function resolveCuaReleaseArchiveForPackaging({
  workspaceRoot,
  version,
  platform,
  arch,
  env = process.env,
}) {
  const normalizedPlatform = normalizeHelperPlatform(platform);
  const targetKey = `${normalizedPlatform}-${arch}`;
  const explicitArchive =
    env.LCODE_CUA_HELPER_ARCHIVE?.trim() ||
    (normalizedPlatform === "darwin" ? env.LCODE_CUA_MAC_HELPER_ARCHIVE?.trim() : "");
  const explicitSha256 =
    env.LCODE_CUA_HELPER_SHA256?.trim() ||
    (normalizedPlatform === "darwin" ? env.LCODE_CUA_MAC_HELPER_SHA256?.trim() : "");

  if (explicitArchive || explicitSha256) {
    return {
      archive: explicitArchive || undefined,
      sha256: explicitSha256 || undefined,
      origin: "env",
    };
  }

  // CI 严格要求由前序 fetch 步骤显式拉取并锁定线上 Release 归档，禁止静默退回本地构建。
  if (env.GITHUB_ACTIONS === "true" || env.LCODE_CUA_REQUIRE_RELEASE_ARCHIVE === "1") {
    throw new Error(
      `Missing LCODE_CUA_HELPER_ARCHIVE / LCODE_CUA_HELPER_SHA256 for ${targetKey} in release CI`,
    );
  }

  const archiveName = helperArchiveName(version, targetKey);
  const cacheDir = resolveCacheDirectory(env, version, targetKey);
  const cachedArchive = join(cacheDir, archiveName);
  const cachedShaPath = `${cachedArchive}.sha256`;
  if (existsSync(cachedArchive) && existsSync(cachedShaPath)) {
    const cachedSha = (await readFile(cachedShaPath, "utf8")).trim();
    if (SHA256_PATTERN.test(cachedSha) && (await hashFileSha256(cachedArchive)) === cachedSha) {
      return { archive: cachedArchive, sha256: cachedSha, origin: "cache" };
    }
  }

  const repo = await detectGithubRepository(workspaceRoot, env);
  if (repo) {
    try {
      const downloaded = await fetchHelperArchive(
        githubRelease(repo, `cua-helper-v${version}`),
        { version },
        normalizedPlatform,
        arch,
        cacheDir,
      );
      await writeFile(`${downloaded.path}.sha256`, `${downloaded.sha256}\n`, "utf8");
      return { archive: downloaded.path, sha256: downloaded.sha256, origin: "github-release" };
    } catch (error) {
      console.warn(
        `[cua-release-import] online cua-helper-v${version} fetch skipped (${error instanceof Error ? error.message : String(error)}); trying local cua-helper fallback`,
      );
    }
  }

  const localFallback = await buildArchiveFromLocalFallback({
    workspaceRoot,
    version,
    platform: normalizedPlatform,
    arch,
    cacheDir,
    archiveName,
    env,
  });
  if (localFallback) return localFallback;

  throw new Error(
    `Unable to resolve Computer Use Helper ${version} (${targetKey}): publish cua-helper-v${version} on GitHub, set LCODE_CUA_HELPER_ARCHIVE + LCODE_CUA_HELPER_SHA256, or keep local git branch 'cua-helper' available.`,
  );
}
