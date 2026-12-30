/* eslint-disable max-lines -- 6-platform signing, archiving and smoke verification share one release boundary. */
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
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { resolveMacAppSigningPolicy } from "./macos-code-signing.mjs";
import {
  createMacCuaBuildVersion,
  MAC_CUA_HELPER_APP_NAME,
  MAC_CUA_HELPER_BUNDLE_ID,
  resolveMacCuaNodeBuildInput,
  stageMacCuaHelperApp,
} from "./macos-helper-app.mjs";
import {
  createDeterministicNodeCuaZip,
  hashFileSha256,
  importNodeCuaReleaseArchive,
  verifyEmbeddedNodeCuaRelease,
} from "./node-release-archive.mjs";
import { stageCuaNodeRuntimeAssets, XA11Y_NATIVE_PACKAGES } from "./node-runtime-assets.mjs";
import { collectWindowsCuaRuntimeManifestFiles } from "./node-runtime-manifest.mjs";

export { importNodeCuaReleaseArchive, verifyEmbeddedNodeCuaRelease };

const exec = promisify(execFile);
const sha256Pattern = /^[a-f0-9]{64}$/u;
export const MAC_CUA_SIGN_IGNORE =
  "[/\\\\]Contents[/\\\\]Resources[/\\\\]cua-helper[/\\\\]LCode Computer Use\\.app(?:[/\\\\]|$)";

async function publishImmutableFile(sourcePath, destinationPath) {
  await copyFile(sourcePath, destinationPath, 1 /* COPYFILE_EXCL */);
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
    throw new Error("Set LCODE_CUA_HELPER_ARCHIVE to the independently released macOS Helper ZIP");
  if (!sha256Pattern.test(sha256 ?? ""))
    throw new Error("Set LCODE_CUA_HELPER_SHA256 to the released archive sha256");
  if ((sourceId !== undefined && !sha256Pattern.test(sourceId)) || !["arm64", "x64"].includes(arch))
    throw new Error("Invalid macOS Helper release identity");
  const container = join(resourcesDir, "cua-helper");
  await mkdir(container, { recursive: true });
  const scratch = await mkdtemp(join(container, ".import-"));
  try {
    const zip = join(scratch, "release.zip");
    await copyFile(archive, zip);
    if ((await hashFileSha256(zip)) !== sha256)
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
      )
        throw error;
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
  return hashFileSha256(archive);
}

async function buildMacRelease(root, { version, sourceId, nodeVersion, arch, output }) {
  if (process.platform !== "darwin" || process.arch !== arch) {
    throw new Error(`macOS Helper ${arch} releases require a native darwin-${arch} builder`);
  }
  let node = resolveMacCuaNodeBuildInput();
  if (!node.nodeExecutablePath) {
    const nodeExecutablePath = await realpath(process.execPath);
    node = {
      nodeExecutablePath,
      nodeVersion: process.versions.node,
      nodeSha256: await hashFileSha256(nodeExecutablePath),
    };
  }
  if (
    node.nodeVersion?.replace(/^v/u, "") !== nodeVersion ||
    process.versions.node !== nodeVersion
  ) {
    throw new Error("macOS Helper Node version does not match mise.toml");
  }

  const scratch = await mkdtemp(join(output, ".macos-cua-release-"));
  try {
    const { appRoot } = await stageMacCuaHelperApp({
      electronPlatformName: "darwin",
      resourcesDir: scratch,
      targetPlatform: { os: "darwin", arch, key: `darwin-${arch}` },
      lcodeCuaRoot: root,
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
    const targetArchive = join(output, filename);
    await publishImmutableFile(archive, targetArchive);
    return { path: targetArchive, sha256 };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function smokeTestImportedNodeRuntime(runtimePath) {
  const loaderUrl = pathToFileURL(join(runtimePath, "xa11y-native-loader.js")).href;
  const entryUrl = pathToFileURL(join(runtimePath, "helper-entry.js")).href;
  const script = `
    import assert from "node:assert/strict";
    const loader = await import(${JSON.stringify(loaderUrl)});
    const load = loader.loadXa11y ?? loader.default;
    assert.equal(typeof load, "function");
    const raw = await load();
    const xa11y = raw?.default && typeof raw.default === "object" ? raw.default : raw;
    assert.equal(typeof xa11y?.App, "function");
    assert.equal(typeof xa11y?.inputSim, "function");
    const { default: koffi } = await import("koffi");
    assert.equal(typeof koffi.load, "function");
    const entry = await import(${JSON.stringify(entryUrl)});
    assert.equal(typeof entry.runHelperProcess, "function");
  `;
  await exec(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: runtimePath,
    timeout: 20_000,
  });
}

async function buildNodeRelease(root, { platform, arch, version, sourceId, output }) {
  const linuxNativeRoot = process.env.LCODE_CUA_LINUX_XA11Y_NATIVE_ROOT?.trim();
  const dependencyPackageRoots =
    platform === "linux" && linuxNativeRoot
      ? { [XA11Y_NATIVE_PACKAGES.linux[arch]]: resolve(linuxNativeRoot) }
      : undefined;

  const scratch = await mkdtemp(join(tmpdir(), `lcode-cua-${platform}-${arch}-`));
  try {
    const stageOut = join(scratch, "app-out");
    const staged = await stageCuaNodeRuntimeAssets({
      electronPlatformName: platform,
      appOutDir: stageOut,
      targetPlatform: { os: platform, arch, key: `${platform}-${arch}` },
      helperVersion: version,
      sourceId,
      lcodeCuaRoot: root,
      dependencyPackageRoots,
      verifyWindowsPe: platform === "win32",
    });
    const filename = `LCode-Computer-Use-${version}-${platform}-${arch}.zip`;
    const archive = join(scratch, filename);
    const sha256 = await createDeterministicNodeCuaZip(staged.runtimeRoot, archive);
    const verifyResources = join(scratch, "verify-resources");
    const restored = await importNodeCuaReleaseArchive({
      archive,
      sha256,
      platform,
      arch,
      version,
      sourceId,
      resourcesDir: verifyResources,
      verifyWindowsPe: platform === "win32",
    });
    await verifyEmbeddedNodeCuaRelease(restored);
    if (process.platform === platform && process.arch === arch) {
      await smokeTestImportedNodeRuntime(restored.runtimePath);
    }
    const targetArchive = join(output, filename);
    await publishImmutableFile(archive, targetArchive);
    return { path: targetArchive, sha256 };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function buildHelperReleaseArtifact({
  root = resolve(import.meta.dirname, ".."),
  platform,
  arch,
  outputDirectory,
  requireMatchingNodeVersion = process.env.GITHUB_ACTIONS === "true",
}) {
  const normalizedPlatform =
    platform === "mac" ? "darwin" : platform === "win" ? "win32" : platform;
  if (
    !["darwin", "win32", "linux"].includes(normalizedPlatform) ||
    !["arm64", "x64"].includes(arch)
  ) {
    throw new Error(`Unsupported Helper release target: ${String(platform)}-${String(arch)}`);
  }
  const { readCuaReleaseInputs } = await import("./release-inputs.mjs");
  const inputs = await readCuaReleaseInputs(root);
  const refName = process.env.GITHUB_REF_NAME?.trim();
  if (refName?.startsWith("cua-helper-v") && refName !== `cua-helper-v${inputs.version}`) {
    throw new Error(`Tag ${refName} does not match package.json version ${inputs.version}`);
  }
  if (requireMatchingNodeVersion && process.versions.node !== inputs.nodeVersion) {
    throw new Error(
      `Builder Node ${process.versions.node} does not match mise.toml ${inputs.nodeVersion}`,
    );
  }
  const output = resolve(outputDirectory);
  await mkdir(output, { recursive: true });
  if (normalizedPlatform === "darwin") {
    return buildMacRelease(root, { ...inputs, arch, output });
  }
  return buildNodeRelease(root, {
    ...inputs,
    platform: normalizedPlatform,
    arch,
    output,
  });
}

if (import.meta.main) {
  const [command, platform, arch, output, ...extra] = process.argv.slice(2);
  if (command !== "build" || !platform || !arch || !output || extra.length) {
    throw new Error(
      "Usage: release-artifact.mjs build <darwin|win32|linux> <arm64|x64> <output-dir>",
    );
  }
  const result = await buildHelperReleaseArtifact({ platform, arch, outputDirectory: output });
  console.log(JSON.stringify(result));
}
