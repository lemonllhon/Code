import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { readPinnedCuaHelperReleaseConfig } from "../../../scripts/cua-helper-release-registry.mjs";
import { resolveCuaReleaseArchiveForPackaging } from "./cua-release-local-resolver.mjs";
import {
  hashFileSha256,
  importNodeCuaReleaseArchive,
  verifyEmbeddedNodeCuaRelease,
} from "./cua-release-node-archive.mjs";
import { collectWindowsCuaRuntimeManifestFiles } from "./windows-cua-runtime-manifest.mjs";

export { importNodeCuaReleaseArchive, verifyEmbeddedNodeCuaRelease };

const exec = promisify(execFile);
const sha256Pattern = /^[a-f0-9]{64}$/u;
export const MAC_CUA_HELPER_APP_NAME = "LCode Computer Use.app";
export const MAC_CUA_HELPER_BUNDLE_ID = "dev.lcode.cua-helper";
export const MAC_CUA_SIGN_IGNORE =
  "[/\\\\]Contents[/\\\\]Resources[/\\\\]cua-helper[/\\\\]LCode Computer Use\\.app(?:[/\\\\]|$)";

export function createMacCuaBuildVersion(buildIdentity) {
  if (
    typeof buildIdentity !== "string" ||
    !buildIdentity.trim() ||
    buildIdentity.trim() !== buildIdentity
  ) {
    throw new Error("Helper build identity must be non-empty");
  }
  // 原因：cua-helper 分支构建 macOS Helper 时按 `((uint16 % 65535) + 1)` 规避 Apple CFBundleVersion 出现 0 段，
  // 此前解耦抽取时漏掉 `% 65_535 + 1` 导致三段构建号均少 1 并在 afterPack 触发 manifest identity mismatch；
  // 修复依据：与 cua-helper:scripts/macos-helper-app.mjs 保持逐字节一致的三段非零映射公式。
  const digest = createHash("sha256").update(buildIdentity).digest();
  return [0, 2, 4].map((offset) => String((digest.readUInt16BE(offset) % 65_535) + 1)).join(".");
}

async function hashSignedBundle(appPath) {
  if (!(await lstat(appPath)).isDirectory()) throw new Error("Invalid macOS Helper bundle root");
  const files = await collectWindowsCuaRuntimeManifestFiles(await realpath(appPath));
  const hash = createHash("sha256");
  for (const file of files) {
    const { mode } = await stat(join(appPath, file.path));
    hash.update(JSON.stringify([file.path, file.sha256, mode & 0o777]) + "\n");
  }
  return hash.digest("hex");
}

async function readSigningInfo(appPath) {
  const { stderr } = await exec("/usr/bin/codesign", ["-d", "--verbose=4", appPath]);
  return {
    identifier: /^Identifier=(.*)$/mu.exec(stderr)?.[1],
    adhoc: /^Signature=adhoc$/mu.test(stderr),
    team: /^TeamIdentifier=([A-Z0-9]+)$/mu.exec(stderr)?.[1],
  };
}

async function verifyMacCuaSignature(appPath, { arch, version, sourceId, requireAdhoc }) {
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
  const signature = await readSigningInfo(appPath);
  if (
    signature.identifier !== MAC_CUA_HELPER_BUNDLE_ID ||
    (requireAdhoc ? !signature.adhoc : signature.adhoc || !signature.team)
  ) {
    throw new Error("macOS Helper signature identity is incompatible with desktop signing policy");
  }
  const { stdout: plistJson } = await exec("/usr/bin/plutil", [
    "-convert",
    "json",
    "-o",
    "-",
    join(appPath, "Contents", "Info.plist"),
  ]);
  const plist = JSON.parse(plistJson);
  if (
    plist.CFBundleIdentifier !== MAC_CUA_HELPER_BUNDLE_ID ||
    plist.CFBundleExecutable !== "LCode Computer Use" ||
    plist.CFBundleShortVersionString !== version ||
    plist.CFBundleVersion !== createMacCuaBuildVersion(sourceId)
  ) {
    throw new Error("macOS Helper Info.plist identity mismatch");
  }
  const { stdout: archs } = await exec("/usr/bin/lipo", [
    "-archs",
    join(appPath, "Contents", "MacOS", plist.CFBundleExecutable),
  ]);
  if (archs.trim() !== (arch === "arm64" ? "arm64" : "x86_64")) {
    throw new Error("macOS Helper executable architecture mismatch");
  }
  return signature;
}

async function extractMacCuaRelease(archive, destination) {
  await exec("/usr/bin/ditto", ["-x", "-k", archive, destination]);
}

export async function importMacCuaReleaseArchive({
  archive,
  sha256,
  version,
  sourceId,
  arch,
  resourcesDir,
  requireAdhoc = true,
  extract = extractMacCuaRelease,
  verifySignature = verifyMacCuaSignature,
}) {
  if (!archive) {
    throw new Error("Set LCODE_CUA_HELPER_ARCHIVE to the independently released macOS Helper ZIP");
  }
  if (!sha256Pattern.test(sha256 ?? "")) {
    throw new Error("Set LCODE_CUA_HELPER_SHA256 to the released archive sha256");
  }
  if (
    (sourceId !== undefined && !sha256Pattern.test(sourceId)) ||
    !["arm64", "x64"].includes(arch)
  ) {
    throw new Error("Invalid macOS Helper release identity");
  }
  const container = join(resourcesDir, "cua-helper");
  await mkdir(container, { recursive: true });
  const scratch = await mkdtemp(join(container, ".import-"));
  try {
    const zip = join(scratch, "release.zip");
    await copyFile(archive, zip);
    if ((await hashFileSha256(zip)) !== sha256) {
      throw new Error("macOS Helper archive sha256 mismatch");
    }
    const expanded = join(scratch, "expanded");
    await mkdir(expanded);
    await extract(zip, expanded);
    const entries = await readdir(expanded, { withFileTypes: true });
    if (
      entries.length !== 1 ||
      entries[0].name !== MAC_CUA_HELPER_APP_NAME ||
      !entries[0].isDirectory()
    ) {
      throw new Error("Unexpected macOS Helper archive root");
    }
    const extractedApp = join(expanded, MAC_CUA_HELPER_APP_NAME);
    const digest = await hashSignedBundle(extractedApp);
    const manifest = JSON.parse(
      await readFile(join(extractedApp, "Contents/Resources/runtime-manifest.json"), "utf8"),
    );
    const resolvedSourceId = sourceId ?? manifest.sourceId;
    if (
      manifest.schemaVersion !== 1 ||
      manifest.platform !== "darwin" ||
      manifest.bundleId !== MAC_CUA_HELPER_BUNDLE_ID ||
      manifest.arch !== arch ||
      manifest.appVersion !== version ||
      !sha256Pattern.test(resolvedSourceId ?? "") ||
      manifest.sourceId !== resolvedSourceId ||
      manifest.buildVersion !== createMacCuaBuildVersion(resolvedSourceId)
    ) {
      throw new Error("macOS Helper runtime manifest identity mismatch");
    }
    const signature = await verifySignature(extractedApp, {
      arch,
      version,
      sourceId: resolvedSourceId,
      requireAdhoc,
    });
    const appPath = join(container, MAC_CUA_HELPER_APP_NAME);
    try {
      await rename(extractedApp, appPath);
    } catch (error) {
      if (
        !["EEXIST", "ENOTEMPTY"].includes(error.code) ||
        (await hashSignedBundle(appPath)) !== digest
      ) {
        throw error;
      }
    }
    return {
      platform: "darwin",
      appPath,
      digest,
      team: signature?.team,
      sourceId: resolvedSourceId,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function verifyEmbeddedMacCuaRelease(release, outerAppPath) {
  if (!release || (await hashSignedBundle(release.appPath)) !== release.digest) {
    throw new Error("macOS Helper changed during desktop signing");
  }
  if (
    release.team &&
    (!outerAppPath || (await readSigningInfo(outerAppPath)).team !== release.team)
  ) {
    throw new Error("macOS Helper and desktop signing team mismatch");
  }
}

export async function importCuaReleaseForTarget({
  workspaceRoot,
  targetPlatform,
  resourcesDir,
  requireAdhoc = true,
  env = process.env,
}) {
  const { version } = await readPinnedCuaHelperReleaseConfig(workspaceRoot);
  const resolved = await resolveCuaReleaseArchiveForPackaging({
    workspaceRoot,
    version,
    platform: targetPlatform.os,
    arch: targetPlatform.arch,
    env,
  });
  console.log(
    `[cua-release-import] importing Helper ${version} (${targetPlatform.key}, source=${resolved.origin})`,
  );
  if (targetPlatform.os === "darwin") {
    return importMacCuaReleaseArchive({
      archive: resolved.archive,
      sha256: resolved.sha256,
      version,
      arch: targetPlatform.arch,
      resourcesDir,
      requireAdhoc,
    });
  }
  return importNodeCuaReleaseArchive({
    archive: resolved.archive,
    sha256: resolved.sha256,
    platform: targetPlatform.os,
    arch: targetPlatform.arch,
    version,
    resourcesDir,
  });
}

export async function verifyEmbeddedCuaRelease(release, outerAppPath) {
  if (!release) throw new Error("Missing imported CUA Helper release record");
  if (release.platform === "darwin") {
    await verifyEmbeddedMacCuaRelease(release, outerAppPath);
    return;
  }
  await verifyEmbeddedNodeCuaRelease(release);
}

export function createCuaReleaseChecks() {
  // Linux 及没有签名的构建会跳过 afterSign。保留导入时的原始摘要到构建完成，
  // 禁止在最终阶段从产物重新登记可信摘要，防止漏掉签名或后续 hook 改写的内容。
  const imported = new Map();
  const verify = async (resourcesDir) => {
    const release = imported.get(resourcesDir);
    await verifyEmbeddedCuaRelease(
      release,
      release?.platform === "darwin" ? resolve(resourcesDir, "../..") : undefined,
    );
  };
  return {
    record(resourcesDir, release) {
      imported.set(resourcesDir, release);
    },
    afterSign: verify,
    async afterAllArtifactBuild() {
      if (imported.size === 0) throw new Error("Missing imported CUA Helper release record");
      for (const directory of imported.keys()) await verify(directory);
      imported.clear();
      return [];
    },
  };
}
