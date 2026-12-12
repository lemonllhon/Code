import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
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
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout } from "node:timers/promises";
import yauzl from "yauzl";
import {
  compareCanonicalPaths,
  requireCanonicalWindowsRuntimePath,
} from "./windows-cua-runtime-manifest.mjs";

const RUNTIME_MANIFEST_NAME = "runtime-manifest.json";
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ELF_CLASS_64 = 2;
const ELF_DATA_LITTLE_ENDIAN = 1;
const ELF_TYPE_SHARED_OBJECT = 3;
const MAX_LINUX_GLIBC_VERSION = [2, 28, 0];
const LINUX_ELF_MACHINE = { arm64: 183, x64: 62 };
const WINDOWS_PE_MACHINE = { arm64: 0xaa64, x64: 0x8664 };
const WINDOWS_RENAME_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_DELAYS_MS = [50, 100, 200, 400, 800];
const XA11Y_NATIVE_PACKAGES = {
  linux: {
    arm64: "@crowecawcaw/xa11y-linux-arm64-gnu",
    x64: "@crowecawcaw/xa11y-linux-x64-gnu",
  },
  win32: {
    arm64: "@crowecawcaw/xa11y-win32-arm64-msvc",
    x64: "@crowecawcaw/xa11y-win32-x64-msvc",
  },
};

function compareVersionParts(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function requireCompatibleLinuxNativeElf(bytes, arch, label) {
  const expectedMachine = LINUX_ELF_MACHINE[arch];
  if (
    expectedMachine === undefined ||
    bytes.length < 20 ||
    bytes[0] !== 0x7f ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0x4c ||
    bytes[3] !== 0x46 ||
    bytes[4] !== ELF_CLASS_64 ||
    bytes[5] !== ELF_DATA_LITTLE_ENDIAN ||
    bytes[16] !== ELF_TYPE_SHARED_OBJECT ||
    bytes[17] !== 0
  ) {
    throw new Error(`${label} must be a 64-bit little-endian ELF shared object`);
  }
  const machine = bytes[18] | (bytes[19] << 8);
  if (machine !== expectedMachine) {
    throw new Error(`${label} ELF architecture does not match linux-${arch}`);
  }
  const contents = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const versions = Array.from(contents.matchAll(/GLIBC_(\d+)\.(\d+)(?:\.(\d+))?/gu), (match) => ({
    label: match[0],
    parts: [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)],
  }));
  if (versions.length === 0) {
    throw new Error(`${label} has no GLIBC symbol version requirements`);
  }
  const highest = versions.reduce((current, candidate) =>
    compareVersionParts(candidate.parts, current.parts) > 0 ? candidate : current,
  );
  if (compareVersionParts(highest.parts, MAX_LINUX_GLIBC_VERSION) > 0) {
    throw new Error(`${label} requires ${highest.label}; maximum supported is GLIBC_2.28`);
  }
}

export function requireCompatibleWindowsNativePe(bytes, arch, label) {
  const expectedMachine = WINDOWS_PE_MACHINE[arch];
  if (
    expectedMachine === undefined ||
    bytes.length < 64 ||
    bytes[0] !== 0x4d ||
    bytes[1] !== 0x5a
  ) {
    throw new Error(`${label} must be a valid Windows PE DLL`);
  }
  const peOffset =
    (bytes[0x3c] | (bytes[0x3d] << 8) | (bytes[0x3e] << 16) | (bytes[0x3f] << 24)) >>> 0;
  if (
    peOffset + 6 > bytes.length ||
    bytes[peOffset] !== 0x50 ||
    bytes[peOffset + 1] !== 0x45 ||
    bytes[peOffset + 2] !== 0x00 ||
    bytes[peOffset + 3] !== 0x00
  ) {
    throw new Error(`${label} is missing a valid PE signature`);
  }
  const machine = bytes[peOffset + 4] | (bytes[peOffset + 5] << 8);
  if (machine !== expectedMachine) {
    throw new Error(`${label} PE architecture does not match win32-${arch}`);
  }
}

export async function hashFileSha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function walkRuntimeFiles(rootRealPath, relativeDirectory = "") {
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
      files.push(...(await walkRuntimeFiles(rootRealPath, relativePath)));
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(`Non-regular entry inside CUA runtime: ${relativePath}`);
    }
    if (relativePath === RUNTIME_MANIFEST_NAME) continue;
    const bytes = await readFile(resolve(rootRealPath, ...relativePath.split("/")));
    files.push({
      path: relativePath,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return files.sort((left, right) => compareCanonicalPaths(left.path, right.path));
}

export async function hashNodeRuntimeTree(runtimeRoot) {
  const stats = await lstat(runtimeRoot);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error("Invalid CUA Node Helper runtime directory");
  }
  const rootRealPath = await realpath(runtimeRoot);
  const manifestHash = createHash("sha256")
    .update(await readFile(join(rootRealPath, RUNTIME_MANIFEST_NAME)))
    .digest("hex");
  const files = await walkRuntimeFiles(rootRealPath);
  const hash = createHash("sha256");
  hash.update(`${RUNTIME_MANIFEST_NAME}:${manifestHash}\n`);
  for (const file of files) hash.update(`${file.path}:${file.sha256}\n`);
  return hash.digest("hex");
}

async function extractNodeCuaZip(archivePath, destinationDir) {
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
        // ignore close failure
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

async function moveVerifiedRuntime(source, target, { hostPlatform, renameDirectory, wait }) {
  // Windows 下短暂打开 .node 文件就能阻止父目录改名。仅重试同一次移动，不能再次删除目标。
  for (let attempt = 0; ; attempt++) {
    try {
      await renameDirectory(source, target);
      return;
    } catch (error) {
      if (
        hostPlatform !== "win32" ||
        !WINDOWS_RENAME_ERRORS.has(error.code) ||
        attempt === RENAME_DELAYS_MS.length
      ) {
        throw error;
      }
      await wait(RENAME_DELAYS_MS[attempt]);
      const targetAbsent = await lstat(target).then(
        () => false,
        (statError) => statError.code === "ENOENT",
      );
      if (!targetAbsent) throw error;
    }
  }
}

export async function importNodeCuaReleaseArchive({
  archive,
  sha256,
  platform,
  arch,
  version,
  sourceId,
  resourcesDir,
  verifyWindowsPe = true,
  hostPlatform = process.platform,
  renameDirectory = rename,
  wait = setTimeout,
}) {
  if (!["win32", "linux"].includes(platform) || !["x64", "arm64"].includes(arch)) {
    throw new Error(`Unsupported CUA Node Helper target: ${String(platform)}-${String(arch)}`);
  }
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
  const cleanup = () => rm(scratch, { recursive: true, force: true });
  let release;
  try {
    const zipCopy = join(scratch, "release.zip");
    await copyFile(archive, zipCopy);
    if ((await hashFileSha256(zipCopy)) !== sha256) {
      throw new Error(`${platform}-${arch} CUA Helper archive sha256 mismatch`);
    }
    const expanded = join(scratch, "cua-helper");
    await extractNodeCuaZip(zipCopy, expanded);
    const rootRealPath = await realpath(expanded);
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

    const actualFiles = await walkRuntimeFiles(rootRealPath);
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

    const digest = await hashNodeRuntimeTree(rootRealPath);
    const targetPath = join(toolsDir, "cua-helper");
    await rm(targetPath, { recursive: true, force: true });
    await moveVerifiedRuntime(expanded, targetPath, { hostPlatform, renameDirectory, wait });
    release = {
      platform,
      runtimePath: targetPath,
      digest,
      sourceId: manifest.sourceId,
    };
  } catch (error) {
    // 同一文件占用也可能阻止清理，清理失败不能掩盖最初的导入错误。
    await cleanup().catch((cleanupError) => {
      console.warn("[cua-release-import] failed to remove temporary directory:", cleanupError);
    });
    throw error;
  }
  await cleanup();
  return release;
}

export async function verifyEmbeddedNodeCuaRelease(release) {
  if (
    !release?.runtimePath ||
    (await hashNodeRuntimeTree(release.runtimePath)) !== release.digest
  ) {
    throw new Error("CUA Node Helper changed during desktop packaging/signing");
  }
}
