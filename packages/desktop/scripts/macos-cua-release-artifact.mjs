import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  link,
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
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { resolveMacAppSigningPolicy } from "./macos-code-signing.mjs";
import {
  createMacCuaBuildVersion,
  MAC_CUA_HELPER_APP_NAME,
  MAC_CUA_HELPER_BUNDLE_ID,
  resolveMacCuaNodeBuildInput,
  stageMacCuaHelperApp,
} from "./macos-cua-helper-app.mjs";
import { collectWindowsCuaRuntimeManifestFiles } from "./windows-cua-runtime-manifest.mjs";

const exec = promisify(execFile);
const sha256Pattern = /^[a-f0-9]{64}$/u;
export const MAC_CUA_SIGN_IGNORE =
  "[/\\\\]Contents[/\\\\]Resources[/\\\\]cua-helper[/\\\\]LCode Computer Use\\.app(?:[/\\\\]|$)";

async function hashArchive(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function hashSignedBundle(appPath) {
  // 使用完整签名后的清单，包括 SEA、PiP 和 CodeResources，避免外层签名改写授权主体。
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
  if (archs.trim() !== (arch === "arm64" ? "arm64" : "x86_64"))
    throw new Error("macOS Helper executable architecture mismatch");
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
  if (!archive)
    throw new Error(
      "Set LCODE_CUA_MAC_HELPER_ARCHIVE to the independently released macOS Helper ZIP",
    );
  if (!sha256Pattern.test(sha256 ?? ""))
    throw new Error("Set LCODE_CUA_MAC_HELPER_SHA256 to the released archive sha256");
  if (!sha256Pattern.test(sourceId) || !["arm64", "x64"].includes(arch))
    throw new Error("Invalid macOS Helper release identity");
  const container = join(resourcesDir, "cua-helper");
  await mkdir(container, { recursive: true });
  const scratch = await mkdtemp(join(container, ".import-"));
  try {
    const zip = join(scratch, "release.zip");
    await copyFile(archive, zip);
    if ((await hashArchive(zip)) !== sha256)
      throw new Error("macOS Helper archive sha256 mismatch");
    const expanded = join(scratch, "expanded");
    await mkdir(expanded);
    await extract(zip, expanded);
    const entries = await readdir(expanded, { withFileTypes: true });
    if (
      entries.length !== 1 ||
      entries[0].name !== MAC_CUA_HELPER_APP_NAME ||
      !entries[0].isDirectory()
    )
      throw new Error("Unexpected macOS Helper archive root");
    const extractedApp = join(expanded, MAC_CUA_HELPER_APP_NAME);
    const digest = await hashSignedBundle(extractedApp);
    const manifest = JSON.parse(
      await readFile(join(extractedApp, "Contents/Resources/runtime-manifest.json"), "utf8"),
    );
    if (
      manifest.schemaVersion !== 1 ||
      manifest.platform !== "darwin" ||
      manifest.bundleId !== MAC_CUA_HELPER_BUNDLE_ID ||
      manifest.arch !== arch ||
      manifest.appVersion !== version ||
      manifest.sourceId !== sourceId ||
      manifest.buildVersion !== createMacCuaBuildVersion(sourceId)
    ) {
      throw new Error("macOS Helper runtime manifest identity mismatch");
    }
    const signature = await verifySignature(extractedApp, {
      arch,
      version,
      sourceId,
      requireAdhoc,
    });
    const appPath = join(container, MAC_CUA_HELPER_APP_NAME);
    try {
      await rename(extractedApp, appPath);
    } catch (error) {
      // 重试同一次打包只接受完全一致的成品，遇到残留的不同组件则要求清理构建输出。
      if (
        !["EEXIST", "ENOTEMPTY"].includes(error.code) ||
        (await hashSignedBundle(appPath)) !== digest
      )
        throw error;
    }
    return { appPath, digest, team: signature?.team };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function verifyEmbeddedMacCuaRelease(release, outerAppPath) {
  if (!release || (await hashSignedBundle(release.appPath)) !== release.digest)
    throw new Error("macOS Helper changed during desktop signing");
  if (
    release.team &&
    (!outerAppPath || (await readSigningInfo(outerAppPath)).team !== release.team)
  ) {
    throw new Error("macOS Helper and desktop signing team mismatch");
  }
}

export async function signAndArchiveMacCuaRelease(
  appPath,
  archive,
  { version, sourceId, arch },
  policy = resolveMacAppSigningPolicy(),
) {
  const { signAsync } = createRequire(import.meta.url)("@electron/osx-sign");
  const manifest = JSON.parse(
    await readFile(join(appPath, "Contents/Resources/runtime-manifest.json"), "utf8"),
  );
  // osx-sign 会把图标等二进制资源也当作代码。只重签构建清单中本机代码，其他资源由 bundle seal 覆盖。
  const codePaths = new Set([
    appPath,
    ...manifest.signedMutablePaths.map((path) => join(appPath, path)),
  ]);
  await signAsync({
    app: appPath,
    identity: policy.identity,
    identityValidation: !policy.requireAdhoc,
    ignore: (path) => !codePaths.has(path),
    platform: "darwin",
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    gatekeeperAssess: false,
    strictVerify: true,
    optionsForFile: () => ({
      hardenedRuntime: policy.hardenedRuntime,
      ...(policy.requireAdhoc ? { timestamp: "none" } : {}),
      entitlements: resolve(import.meta.dirname, "../build/entitlements.mac.inherit.plist"),
    }),
  });
  await verifyMacCuaSignature(appPath, {
    version,
    sourceId,
    arch,
    requireAdhoc: policy.requireAdhoc,
  });
  await exec("/usr/bin/ditto", [
    "-c",
    "-k",
    "--norsrc",
    "--noextattr",
    "--keepParent",
    appPath,
    archive,
  ]);
  return hashArchive(archive);
}

async function buildRelease(version, sourceId, outputDirectory) {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch))
    throw new Error("macOS Helper releases require a native arm64 or x64 macOS builder");
  const { readMacCuaReleaseInputs } = await import("./macos-cua-release-inputs.mjs");
  const root = resolve(import.meta.dirname, "../../..");
  const inputs = await readMacCuaReleaseInputs(root);
  if (version !== inputs.version || sourceId !== inputs.sourceId)
    throw new Error("macOS Helper source or release version mismatch");
  const node = resolveMacCuaNodeBuildInput();
  if (
    node.nodeVersion?.replace(/^v/u, "") !== inputs.nodeVersion ||
    process.versions.node !== inputs.nodeVersion
  )
    throw new Error("macOS Helper Node version does not match mise.toml");
  const output = resolve(outputDirectory);
  await mkdir(output, { recursive: true });
  const scratch = await mkdtemp(join(output, ".macos-cua-release-"));
  try {
    const { arch } = process;
    const { appRoot } = await stageMacCuaHelperApp({
      electronPlatformName: "darwin",
      resourcesDir: scratch,
      targetPlatform: { os: "darwin", arch, key: `darwin-${arch}` },
      lcodeCuaRoot: join(root, "packages/lcode-cua"),
      appVersion: version,
      buildIdentity: sourceId,
      sourceId,
      ...node,
    });
    const filename = `LCode-Computer-Use-${version}-darwin-${arch}.zip`;
    const archive = join(scratch, filename);
    const identity = { version, sourceId, arch };
    const policy = resolveMacAppSigningPolicy();
    const sha256 = await signAndArchiveMacCuaRelease(appRoot, archive, identity, policy);
    const restored = await importMacCuaReleaseArchive({
      archive,
      sha256,
      ...identity,
      requireAdhoc: policy.requireAdhoc,
      resourcesDir: join(scratch, "verify"),
    });
    if (restored.digest !== (await hashSignedBundle(appRoot)))
      throw new Error("macOS Helper ZIP changed signed files");
    // 归档往返后实跑实际 SEA 和 Koffi。预检只读系统权限，CI 上正常拒绝也算成功。
    const exitLog = join(scratch, "preflight.jsonl");
    await exec(
      join(restored.appPath, "Contents/MacOS/LCode Computer Use"),
      [
        "--socket",
        join(scratch, "preflight.sock"),
        "--permission-preflight",
        "screen_recording",
        "--exit-log",
        exitLog,
      ],
      { timeout: 30_000 },
    );
    const preflight = JSON.parse(await readFile(exitLog, "utf8"));
    if (
      preflight.event !== "permission_preflight" ||
      preflight.capability !== "screen_recording" ||
      !["granted", "denied"].includes(preflight.state)
    ) {
      throw new Error("Archived macOS Helper native permission preflight failed");
    }
    // 同一文件系统的 link 原子发布完整归档；输出已存在时失败，防止覆盖既有的发行字节。
    await link(archive, join(output, filename));
    return sha256;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [command, version, sourceId, output, ...extra] = process.argv.slice(2);
  if (command !== "build" || !version || !sourceId || !output || extra.length)
    throw new Error(
      "Usage: macos-cua-release-artifact.mjs build <version> <source-id> <output-dir>",
    );
  console.log(await buildRelease(version, sourceId, output));
}
