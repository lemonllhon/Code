import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import yazl from "yazl";
import {
  requireCompatibleLinuxNativeElf,
  requireCompatibleWindowsNativePe,
  XA11Y_NATIVE_PACKAGES,
} from "./node-runtime-assets.mjs";
import {
  compareCanonicalPaths,
  requireCanonicalWindowsRuntimePath,
} from "./node-runtime-manifest.mjs";

const RUNTIME_MANIFEST_NAME = "runtime-manifest.json";
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const FIXED_ZIP_MTIME = new Date("2026-01-01T00:00:00.000Z");

export async function hashFileSha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function hashNodeRuntimeTree(runtimeRoot) {
  const stats = await lstat(runtimeRoot);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Invalid CUA Node Helper runtime directory");
  }
  const rootRealPath = await realpath(runtimeRoot);
  const manifestBytes = await readFile(join(rootRealPath, RUNTIME_MANIFEST_NAME));
  const manifestHash = createHash("sha256").update(manifestBytes).digest("hex");
  const files = await collectNonManifestFiles(rootRealPath);
  const hash = createHash("sha256");
  hash.update(`${RUNTIME_MANIFEST_NAME}:${manifestHash}\n`);
  for (const file of files) {
    hash.update(`${file.path}:${file.sha256}\n`);
  }
  return hash.digest("hex");
}

async function collectNonManifestFiles(rootRealPath) {
  const manifest = JSON.parse(await readFile(join(rootRealPath, RUNTIME_MANIFEST_NAME), "utf8"));
  if (!Array.isArray(manifest?.files)) {
    throw new Error("CUA Node Helper runtime-manifest.json has invalid files list");
  }
  return walkVerifiedRuntimeFiles(rootRealPath, "");
}

async function walkVerifiedRuntimeFiles(rootRealPath, relativeDirectory) {
  const { readdir } = await import("node:fs/promises");
  const directoryPath = relativeDirectory
    ? resolve(rootRealPath, ...relativeDirectory.split("/"))
    : rootRealPath;
  const dirStats = await lstat(directoryPath);
  if (!dirStats.isDirectory() || dirStats.isSymbolicLink()) {
    throw new Error(`Invalid runtime directory: ${relativeDirectory || "."}`);
  }
  const entries = await readdir(directoryPath, { withFileTypes: true });
  entries.sort((left, right) => compareCanonicalPaths(left.name, right.name));
  const files = [];
  const seenLower = new Set();
  for (const entry of entries) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    requireCanonicalWindowsRuntimePath(relativePath, `runtime file ${relativePath}`);
    if (seenLower.has(entry.name.toLowerCase())) {
      throw new Error(`Case-colliding runtime file: ${relativePath}`);
    }
    seenLower.add(entry.name.toLowerCase());
    if (entry.isSymbolicLink()) {
      throw new Error(`Symlink is forbidden inside CUA runtime: ${relativePath}`);
    }
    if (entry.isDirectory()) {
      files.push(...(await walkVerifiedRuntimeFiles(rootRealPath, relativePath)));
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(`Non-regular entry inside CUA runtime: ${relativePath}`);
    }
    if (relativePath === RUNTIME_MANIFEST_NAME) continue;
    const fullPath = resolve(rootRealPath, ...relativePath.split("/"));
    const bytes = await readFile(fullPath);
    files.push({
      path: relativePath,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return files.sort((left, right) => compareCanonicalPaths(left.path, right.path));
}

export async function createDeterministicNodeCuaZip(runtimeRoot, archivePath) {
  const rootRealPath = await realpath(runtimeRoot);
  const files = await walkVerifiedRuntimeFiles(rootRealPath, "");
  const manifestPath = join(rootRealPath, RUNTIME_MANIFEST_NAME);
  const manifestStats = await lstat(manifestPath);
  if (!manifestStats.isFile() || manifestStats.isSymbolicLink()) {
    throw new Error("Missing runtime-manifest.json when archiving CUA Node Helper");
  }

  const allPaths = [RUNTIME_MANIFEST_NAME, ...files.map((item) => item.path)].sort(
    compareCanonicalPaths,
  );
  const zipfile = new yazl.ZipFile();
  for (const relativePath of allPaths) {
    zipfile.addFile(resolve(rootRealPath, ...relativePath.split("/")), relativePath, {
      mtime: FIXED_ZIP_MTIME,
      mode: 0o100644,
    });
  }
  zipfile.end();
  await mkdir(dirname(archivePath), { recursive: true });
  await pipeline(zipfile.outputStream, createWriteStream(archivePath));
  return hashFileSha256(archivePath);
}

export async function extractNodeCuaZip(archivePath, destinationDir) {
  await mkdir(destinationDir, { recursive: true });
  const destinationRealPath = await realpath(destinationDir);
  const zipfile = await new Promise((resolveZip, rejectZip) => {
    yauzl.open(archivePath, { lazyEntries: true, autoClose: true }, (error, opened) => {
      if (error || !opened) rejectZip(error ?? new Error("Failed to open zip archive"));
      else resolveZip(opened);
    });
  });

  const seenPaths = new Set();
  await new Promise((resolveDone, rejectDone) => {
    const fail = (error) => {
      try {
        zipfile.close();
      } catch {
        // ignore close error
      }
      rejectDone(error);
    };
    zipfile.on("error", fail);
    zipfile.on("end", resolveDone);
    zipfile.on("entry", (entry) => {
      (async () => {
        if (entry.fileName.endsWith("/")) {
          zipfile.readEntry();
          return;
        }
        const canonicalPath = requireCanonicalWindowsRuntimePath(
          entry.fileName,
          `archive entry ${entry.fileName}`,
        );
        const lower = canonicalPath.toLowerCase();
        if (seenPaths.has(lower)) {
          throw new Error(`Duplicate or case-colliding archive entry: ${canonicalPath}`);
        }
        seenPaths.add(lower);
        const outputPath = resolve(destinationRealPath, ...canonicalPath.split("/"));
        await mkdir(dirname(outputPath), { recursive: true });
        const readStream = await new Promise((res, rej) => {
          zipfile.openReadStream(entry, (err, stream) => {
            if (err || !stream) rej(err ?? new Error(`Cannot read ${canonicalPath}`));
            else res(stream);
          });
        });
        await pipeline(readStream, createWriteStream(outputPath, { flags: "wx" }));
        zipfile.readEntry();
      })().catch(fail);
    });
    zipfile.readEntry();
  });
}

export async function verifyExtractedNodeCuaRuntime(
  runtimeRoot,
  { platform, arch, version, sourceId, verifyWindowsPe = false },
) {
  if (!["win32", "linux"].includes(platform) || !["x64", "arm64"].includes(arch)) {
    throw new Error(`Unsupported CUA Node Helper target: ${String(platform)}-${String(arch)}`);
  }
  const rootRealPath = await realpath(runtimeRoot);
  const manifest = JSON.parse(await readFile(join(rootRealPath, RUNTIME_MANIFEST_NAME), "utf8"));
  if (
    manifest.schemaVersion !== 1 ||
    manifest.packageName !== "@lcode/lcode-cua" ||
    manifest.platform !== platform ||
    manifest.arch !== arch ||
    manifest.helperVersion !== version ||
    (sourceId !== undefined && manifest.sourceId !== sourceId) ||
    !SHA256_PATTERN.test(manifest.sourceId ?? "") ||
    manifest.entry !== "helper-entry.js" ||
    manifest.addon !== "xa11y-native-loader.js" ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0
  ) {
    throw new Error("CUA Node Helper runtime-manifest.json identity mismatch");
  }

  const actualFiles = await walkVerifiedRuntimeFiles(rootRealPath, "");
  if (actualFiles.length !== manifest.files.length) {
    throw new Error("CUA Node Helper file count does not match runtime-manifest.json");
  }
  for (let index = 0; index < manifest.files.length; index += 1) {
    const expected = manifest.files[index];
    const actual = actualFiles[index];
    if (
      !expected ||
      expected.path !== actual.path ||
      !SHA256_PATTERN.test(expected.sha256 ?? "") ||
      expected.sha256 !== actual.sha256
    ) {
      throw new Error(
        `CUA Node Helper file integrity mismatch: ${String(expected?.path ?? actual?.path)}`,
      );
    }
  }

  const nativePackageName = XA11Y_NATIVE_PACKAGES[platform][arch];
  const nativePkgJsonPath = resolve(
    rootRealPath,
    "node_modules",
    ...nativePackageName.split("/"),
    "package.json",
  );
  const nativePkg = JSON.parse(await readFile(nativePkgJsonPath, "utf8"));
  const nativeBinaryPath = resolve(
    dirname(nativePkgJsonPath),
    ...requireCanonicalWindowsRuntimePath(nativePkg.main, "native main").split("/"),
  );
  const nativeBytes = await readFile(nativeBinaryPath);
  if (platform === "linux") {
    requireCompatibleLinuxNativeElf(nativeBytes, arch, `${nativePackageName} main`);
  } else if (verifyWindowsPe) {
    requireCompatibleWindowsNativePe(nativeBytes, arch, `${nativePackageName} main`);
  }
  return {
    manifest,
    digest: await hashNodeRuntimeTree(rootRealPath),
  };
}

export async function importNodeCuaReleaseArchive({
  archive,
  sha256,
  platform,
  arch,
  version,
  sourceId,
  resourcesDir,
  verifyWindowsPe = false,
}) {
  if (!archive) {
    throw new Error(
      `Set LCODE_CUA_HELPER_ARCHIVE to the independently released ${platform}-${arch} Helper ZIP`,
    );
  }
  if (!SHA256_PATTERN.test(sha256 ?? "")) {
    throw new Error("Set LCODE_CUA_HELPER_SHA256 to the released archive sha256");
  }
  if (sourceId !== undefined && !SHA256_PATTERN.test(sourceId)) {
    throw new Error("Invalid CUA Node Helper sourceId");
  }

  const toolsDir = join(resourcesDir, "tools");
  await mkdir(toolsDir, { recursive: true });
  const scratch = await mkdtemp(join(toolsDir, ".import-cua-"));
  try {
    const zipCopy = join(scratch, "release.zip");
    await copyFile(archive, zipCopy);
    if ((await hashFileSha256(zipCopy)) !== sha256) {
      throw new Error(`${platform}-${arch} CUA Helper archive sha256 mismatch`);
    }
    const expanded = join(scratch, "cua-helper");
    await extractNodeCuaZip(zipCopy, expanded);
    const verified = await verifyExtractedNodeCuaRuntime(expanded, {
      platform,
      arch,
      version,
      sourceId,
      verifyWindowsPe,
    });
    const targetPath = join(toolsDir, "cua-helper");
    await rm(targetPath, { recursive: true, force: true });
    await rename(expanded, targetPath);
    return {
      platform,
      runtimePath: targetPath,
      digest: verified.digest,
      sourceId: verified.manifest.sourceId,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function verifyEmbeddedNodeCuaRelease(release) {
  if (!release?.runtimePath || (await hashNodeRuntimeTree(release.runtimePath)) !== release.digest) {
    throw new Error("CUA Node Helper changed after import");
  }
}
