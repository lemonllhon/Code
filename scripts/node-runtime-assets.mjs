/* eslint-disable max-lines -- Runtime closure validation and atomic staging share one integrity boundary. */
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { stageKoffiIntoBundledAgents } from "./koffi-package-assets.mjs";
import {
  collectWindowsCuaRuntimeManifestFiles,
  compareCanonicalPaths,
  requireCanonicalWindowsRuntimePath,
} from "./node-runtime-manifest.mjs";

const EXPECTED_PACKAGE_NAME = "@lcode/lcode-cua";
const XA11Y_PACKAGE_NAME = "@crowecawcaw/xa11y";
const RUNTIME_MANIFEST_NAME = "runtime-manifest.json";
const NODE_RUNTIME_SEGMENTS = ["resources", "tools", "cua-helper"];
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ELF_CLASS_64 = 2;
const ELF_DATA_LITTLE_ENDIAN = 1;
const ELF_TYPE_SHARED_OBJECT = 3;
const MAX_LINUX_GLIBC_VERSION = [2, 28, 0];
const LINUX_ELF_MACHINE = {
  arm64: 183,
  x64: 62,
};
const WINDOWS_PE_MACHINE = {
  arm64: 0xaa64,
  x64: 0x8664,
};

export const XA11Y_NATIVE_PACKAGES = {
  darwin: {
    arm64: "@crowecawcaw/xa11y-darwin-arm64",
    x64: "@crowecawcaw/xa11y-darwin-x64",
  },
  linux: {
    arm64: "@crowecawcaw/xa11y-linux-arm64-gnu",
    x64: "@crowecawcaw/xa11y-linux-x64-gnu",
  },
  win32: {
    arm64: "@crowecawcaw/xa11y-win32-arm64-msvc",
    x64: "@crowecawcaw/xa11y-win32-x64-msvc",
  },
};

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyTrimmedString(value) {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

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
    throw new Error(
      `[windows-cua-runtime-assets] ${label} must be a 64-bit little-endian ELF shared object`,
    );
  }
  const machine = bytes[18] | (bytes[19] << 8);
  if (machine !== expectedMachine) {
    throw new Error(
      `[windows-cua-runtime-assets] ${label} ELF architecture does not match linux-${arch}`,
    );
  }

  const contents = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const versions = Array.from(contents.matchAll(/GLIBC_(\d+)\.(\d+)(?:\.(\d+))?/gu), (match) => ({
    label: match[0],
    parts: [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)],
  }));
  if (versions.length === 0) {
    throw new Error(
      `[windows-cua-runtime-assets] ${label} has no GLIBC symbol version requirements`,
    );
  }
  const highest = versions.reduce((current, candidate) =>
    compareVersionParts(candidate.parts, current.parts) > 0 ? candidate : current,
  );
  if (compareVersionParts(highest.parts, MAX_LINUX_GLIBC_VERSION) > 0) {
    throw new Error(
      `[windows-cua-runtime-assets] ${label} requires ${highest.label}; maximum supported is GLIBC_2.28`,
    );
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
    throw new Error(`[windows-cua-runtime-assets] ${label} must be a valid Windows PE DLL`);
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
    throw new Error(`[windows-cua-runtime-assets] ${label} is missing a valid PE signature`);
  }
  const machine = bytes[peOffset + 4] | (bytes[peOffset + 5] << 8);
  if (machine !== expectedMachine) {
    throw new Error(
      `[windows-cua-runtime-assets] ${label} PE architecture does not match win32-${arch}`,
    );
  }
}

function isPathContainedBy(root, candidate) {
  const relativePath = relative(root, candidate);
  return (
    relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
  );
}

async function requireRegularFile(rootRealPath, relativePath, label) {
  const canonicalPath = requireCanonicalWindowsRuntimePath(relativePath, label);
  const absolutePath = resolve(rootRealPath, ...canonicalPath.split("/"));
  if (!isPathContainedBy(rootRealPath, absolutePath) || absolutePath === rootRealPath) {
    throw new Error(`[windows-cua-runtime-assets] ${label} escapes its package root`);
  }

  let stats;
  try {
    stats = await lstat(absolutePath);
  } catch {
    throw new Error(`[windows-cua-runtime-assets] missing ${label}: ${canonicalPath}`);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`[windows-cua-runtime-assets] ${label} must be a regular file`);
  }
  const physicalPath = await realpath(absolutePath);
  if (!isPathContainedBy(rootRealPath, physicalPath)) {
    throw new Error(`[windows-cua-runtime-assets] ${label} resolves outside its package root`);
  }
  return physicalPath;
}

async function readJsonFile(path, label) {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    if (!isPlainObject(value)) throw new Error("not an object");
    return value;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`[windows-cua-runtime-assets] invalid ${label}: ${detail}`);
  }
}

function findLocalModuleSpecifiers(source, fileName) {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  if (sourceFile.parseDiagnostics.length > 0) {
    const firstDiagnostic = sourceFile.parseDiagnostics[0];
    const detail = ts.flattenDiagnosticMessageText(firstDiagnostic.messageText, " ");
    throw new Error(
      `[windows-cua-runtime-assets] cannot parse runtime module ${fileName}: ${detail}`,
    );
  }
  const specifiers = new Set();
  const collect = (node) => {
    const staticSpecifier =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : undefined;
    const dynamicSpecifier =
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0])
        ? node.arguments[0].text
        : undefined;
    for (const specifier of [staticSpecifier, dynamicSpecifier]) {
      if (specifier?.startsWith("./") || specifier?.startsWith("../")) {
        specifiers.add(specifier);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);
  return [...specifiers];
}

export async function collectRuntimeModuleClosure(packageRootRealPath, entryPaths) {
  const rootRealPath = await realpath(packageRootRealPath);
  const pending = [...entryPaths];
  const visited = new Set();

  while (pending.length > 0) {
    const relativePath = pending.pop();
    if (visited.has(relativePath)) continue;
    const sourcePath = await requireRegularFile(
      rootRealPath,
      relativePath,
      `runtime module ${relativePath}`,
    );
    if (!relativePath.endsWith(".js")) {
      throw new Error(
        `[windows-cua-runtime-assets] runtime module must use an explicit .js path: ${relativePath}`,
      );
    }
    visited.add(relativePath);

    const source = await readFile(sourcePath, "utf8");
    for (const specifier of findLocalModuleSpecifiers(source, relativePath)) {
      if (specifier.includes("?") || specifier.includes("#")) {
        throw new Error(
          `[windows-cua-runtime-assets] runtime import must not use query/hash syntax: ${specifier}`,
        );
      }
      const importedPath = resolve(dirname(sourcePath), specifier);
      if (!isPathContainedBy(rootRealPath, importedPath)) {
        throw new Error(
          `[windows-cua-runtime-assets] runtime import escapes package root: ${specifier}`,
        );
      }
      const importedRelativePath = relative(rootRealPath, importedPath).replaceAll(sep, "/");
      requireCanonicalWindowsRuntimePath(importedRelativePath, `runtime import ${specifier}`);
      pending.push(importedRelativePath);
    }
  }

  return [...visited].sort(compareCanonicalPaths);
}

async function copyRegularFile(sourcePath, targetPath) {
  await mkdir(dirname(targetPath), { recursive: true });
  await copyFile(sourcePath, targetPath);
}

async function copyPackageTree(sourceRootRealPath, targetRoot, relativeDirectory = "") {
  const sourceDirectory = relativeDirectory
    ? resolve(sourceRootRealPath, ...relativeDirectory.split("/"))
    : sourceRootRealPath;
  const entries = await readdir(sourceDirectory, { withFileTypes: true });
  entries.sort((left, right) => compareCanonicalPaths(left.name, right.name));

  for (const entry of entries) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      throw new Error(
        `[windows-cua-runtime-assets] dependency package contains a symlink: ${relativePath}`,
      );
    }
    if (entry.isDirectory()) {
      await copyPackageTree(sourceRootRealPath, targetRoot, relativePath);
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(
        `[windows-cua-runtime-assets] dependency package contains a non-file asset: ${relativePath}`,
      );
    }
    const sourcePath = await requireRegularFile(
      sourceRootRealPath,
      relativePath,
      `dependency asset ${relativePath}`,
    );
    await copyRegularFile(sourcePath, resolve(targetRoot, ...relativePath.split("/")));
  }
}

function defaultResolveDependencyPackageRoot(packageName, lcodeCuaRoot, parentPackageRoot) {
  if (parentPackageRoot) {
    try {
      const requireFromParent = createRequire(resolve(parentPackageRoot, "package.json"));
      return dirname(requireFromParent.resolve(`${packageName}/package.json`));
    } catch {
      // Fall back to direct package root resolution.
    }
  }
  const requireFromCua = createRequire(resolve(lcodeCuaRoot, "package.json"));
  return dirname(requireFromCua.resolve(`${packageName}/package.json`));
}

async function resolveDependencyPackage({
  packageName,
  lcodeCuaRoot,
  parentPackageRoot,
  dependencyPackageRoots,
}) {
  const configuredRoot = dependencyPackageRoots?.[packageName];
  let packageRoot;
  try {
    packageRoot =
      configuredRoot ??
      defaultResolveDependencyPackageRoot(packageName, lcodeCuaRoot, parentPackageRoot);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `[windows-cua-runtime-assets] cannot resolve dependency ${packageName}: ${detail}`,
    );
  }
  const packageRootRealPath = await realpath(resolve(packageRoot));
  const packageJsonPath = await requireRegularFile(
    packageRootRealPath,
    "package.json",
    `${packageName} package.json`,
  );
  const packageJson = await readJsonFile(packageJsonPath, `${packageName} package.json`);
  if (packageJson.name !== packageName || !isNonEmptyTrimmedString(packageJson.version)) {
    throw new Error(`[windows-cua-runtime-assets] dependency identity mismatch: ${packageName}`);
  }
  return { packageJson, packageRootRealPath };
}

function requireCuaTarget(electronPlatformName, targetPlatform) {
  const nativePackages = XA11Y_NATIVE_PACKAGES[electronPlatformName];
  const expectedKey = `${electronPlatformName}-${targetPlatform?.arch}`;
  if (
    !nativePackages ||
    targetPlatform?.os !== electronPlatformName ||
    !Object.hasOwn(nativePackages, targetPlatform?.arch) ||
    targetPlatform?.key !== expectedKey
  ) {
    throw new Error(
      `[windows-cua-runtime-assets] unsupported CUA Node target: ${String(targetPlatform?.key)}`,
    );
  }
  return { ...targetPlatform, nativePackageName: nativePackages[targetPlatform.arch] };
}

export async function stageCuaRuntimeTree({
  targetPlatform,
  lcodeCuaRoot,
  runtimeRoot,
  dependencyPackageRoots,
  verifyWindowsPe = false,
  signNativeBinary,
  runtimeContractName = targetPlatform?.os === "darwin"
    ? "macos"
    : targetPlatform?.os === "linux"
      ? "linux"
      : "windows",
}) {
  const cuaTarget = requireCuaTarget(targetPlatform?.os, targetPlatform);
  if (!isNonEmptyTrimmedString(lcodeCuaRoot) || !isAbsolute(lcodeCuaRoot)) {
    throw new Error("[windows-cua-runtime-assets] lcodeCuaRoot must be an absolute path");
  }
  if (!isNonEmptyTrimmedString(runtimeRoot) || !isAbsolute(runtimeRoot)) {
    throw new Error("[windows-cua-runtime-assets] runtimeRoot must be an absolute path");
  }

  const sourceRootRealPath = await realpath(resolve(lcodeCuaRoot));
  const packageJsonPath = await requireRegularFile(
    sourceRootRealPath,
    "package.json",
    "lcode-cua package.json",
  );
  const packageJson = await readJsonFile(packageJsonPath, "lcode-cua package.json");
  const runtimeContract = packageJson.lcodeCuaRuntime;
  const platformContract = isPlainObject(runtimeContract)
    ? runtimeContract[runtimeContractName]
    : null;
  if (
    packageJson.name !== EXPECTED_PACKAGE_NAME ||
    !isNonEmptyTrimmedString(packageJson.version) ||
    !isPlainObject(runtimeContract) ||
    runtimeContract.schema !== 1 ||
    !isPlainObject(platformContract)
  ) {
    throw new Error(
      `[windows-cua-runtime-assets] invalid lcode-cua ${runtimeContractName} runtime contract`,
    );
  }
  const entry = requireCanonicalWindowsRuntimePath(platformContract.entry, "runtime entry");
  const addon = requireCanonicalWindowsRuntimePath(
    platformContract.nativeAddon,
    "native addon loader",
  );
  if (entry !== "helper-entry.js" || addon !== "xa11y-native-loader.js" || entry === addon) {
    throw new Error("[windows-cua-runtime-assets] unexpected lcode-cua runtime artifacts");
  }

  const runtimeModules = await collectRuntimeModuleClosure(sourceRootRealPath, [entry, addon]);
  const xa11yPackage = await resolveDependencyPackage({
    packageName: XA11Y_PACKAGE_NAME,
    lcodeCuaRoot: sourceRootRealPath,
    dependencyPackageRoots,
  });
  const nativePackageName = cuaTarget.nativePackageName;
  const nativePackage = await resolveDependencyPackage({
    packageName: nativePackageName,
    lcodeCuaRoot: sourceRootRealPath,
    parentPackageRoot: xa11yPackage.packageRootRealPath,
    dependencyPackageRoots,
  });
  if (nativePackage.packageJson.version !== xa11yPackage.packageJson.version) {
    throw new Error(
      `[windows-cua-runtime-assets] xa11y native package version mismatch: ${nativePackage.packageJson.version} != ${xa11yPackage.packageJson.version}`,
    );
  }
  const nativeMain = requireCanonicalWindowsRuntimePath(
    nativePackage.packageJson.main,
    `${nativePackageName} main`,
  );
  await requireRegularFile(
    nativePackage.packageRootRealPath,
    nativeMain,
    `${nativePackageName} main`,
  );

  await mkdir(runtimeRoot, { recursive: true });
  if ((await readdir(runtimeRoot)).length > 0) {
    throw new Error("[windows-cua-runtime-assets] runtimeRoot must be empty");
  }
  await copyRegularFile(packageJsonPath, resolve(runtimeRoot, "package.json"));
  for (const runtimeModule of runtimeModules) {
    const sourcePath = await requireRegularFile(
      sourceRootRealPath,
      runtimeModule,
      `runtime module ${runtimeModule}`,
    );
    await copyRegularFile(sourcePath, resolve(runtimeRoot, ...runtimeModule.split("/")));
  }

  const xa11yTargetRoot = resolve(runtimeRoot, "node_modules", ...XA11Y_PACKAGE_NAME.split("/"));
  const nativeTargetRoot = resolve(runtimeRoot, "node_modules", ...nativePackageName.split("/"));
  await copyPackageTree(xa11yPackage.packageRootRealPath, xa11yTargetRoot);
  await copyPackageTree(nativePackage.packageRootRealPath, nativeTargetRoot);
  const stagedNativeBinaryPath = resolve(nativeTargetRoot, ...nativeMain.split("/"));
  if (targetPlatform.os === "linux") {
    requireCompatibleLinuxNativeElf(
      await readFile(stagedNativeBinaryPath),
      targetPlatform.arch,
      `${nativePackageName} main`,
    );
  } else if (targetPlatform.os === "win32" && verifyWindowsPe) {
    requireCompatibleWindowsNativePe(
      await readFile(stagedNativeBinaryPath),
      targetPlatform.arch,
      `${nativePackageName} main`,
    );
  }
  if (typeof signNativeBinary === "function") {
    await signNativeBinary(stagedNativeBinaryPath);
  }
  return {
    packageName: EXPECTED_PACKAGE_NAME,
    packageVersion: packageJson.version,
    entry,
    addon,
    runtimeModules,
    nativePackageName,
    nativeMainRelativePath: `node_modules/${nativePackageName}/${nativeMain}`,
  };
}

export async function stageCuaNodeRuntimeAssets({
  electronPlatformName,
  appOutDir,
  targetPlatform,
  electronVersion,
  helperVersion,
  sourceId,
  lcodeCuaRoot,
  dependencyPackageRoots,
  verifyWindowsPe = false,
  signNativeBinary,
}) {
  if (electronPlatformName !== "win32" && electronPlatformName !== "linux") {
    return { staged: false };
  }
  const nodeTarget = requireCuaTarget(electronPlatformName, targetPlatform);
  const isIndependentRelease = helperVersion !== undefined || sourceId !== undefined;
  if (isIndependentRelease) {
    if (!isNonEmptyTrimmedString(helperVersion) || !SHA256_PATTERN.test(sourceId ?? "")) {
      throw new Error(
        "[windows-cua-runtime-assets] helperVersion and 64-hex sourceId are required for independent Helper releases",
      );
    }
  } else if (!isNonEmptyTrimmedString(electronVersion)) {
    throw new Error("[windows-cua-runtime-assets] electronVersion is required");
  }
  if (!isNonEmptyTrimmedString(appOutDir) || !isAbsolute(appOutDir)) {
    throw new Error("[windows-cua-runtime-assets] appOutDir must be an absolute path");
  }
  const appOutRoot = resolve(appOutDir);
  const runtimeRoot = resolve(appOutRoot, ...NODE_RUNTIME_SEGMENTS);
  if (!isPathContainedBy(appOutRoot, runtimeRoot) || runtimeRoot === appOutRoot) {
    throw new Error("[windows-cua-runtime-assets] runtime target escapes appOutDir");
  }
  const toolsRoot = dirname(runtimeRoot);
  await mkdir(toolsRoot, { recursive: true });
  const stagingRoot = resolve(toolsRoot, `.cua-helper-stage-${randomUUID()}`);
  if (!isPathContainedBy(toolsRoot, stagingRoot) || stagingRoot === toolsRoot) {
    throw new Error("[windows-cua-runtime-assets] staging target escapes tools directory");
  }

  await mkdir(stagingRoot);
  try {
    const runtime = await stageCuaRuntimeTree({
      targetPlatform: nodeTarget,
      lcodeCuaRoot,
      runtimeRoot: stagingRoot,
      dependencyPackageRoots,
      verifyWindowsPe,
      signNativeBinary,
      runtimeContractName: nodeTarget.os === "linux" ? "linux" : "windows",
    });

    // 原来仅 macOS 随包附带 FFI。独立发行的指针读取和桌面租约不能借用主程序的依赖。
    if (isIndependentRelease) {
      const binding = await stageKoffiIntoBundledAgents({
        koffiPackageRoot: dependencyPackageRoots?.koffi ?? lcodeCuaRoot,
        glmDir: stagingRoot,
        targetPlatform: nodeTarget,
      });
      if (nodeTarget.os === "linux") {
        requireCompatibleLinuxNativeElf(await readFile(binding), nodeTarget.arch, "koffi");
      } else if (verifyWindowsPe) {
        requireCompatibleWindowsNativePe(await readFile(binding), nodeTarget.arch, "koffi");
      }
      if (typeof signNativeBinary === "function") await signNativeBinary(binding);
    }
    const files = await collectWindowsCuaRuntimeManifestFiles(await realpath(stagingRoot));
    const manifest = isIndependentRelease
      ? {
          schemaVersion: 1,
          packageName: runtime.packageName,
          packageVersion: runtime.packageVersion,
          helperVersion,
          sourceId,
          platform: nodeTarget.os,
          arch: nodeTarget.arch,
          entry: runtime.entry,
          addon: runtime.addon,
          files,
        }
      : {
          schemaVersion: 1,
          packageName: runtime.packageName,
          packageVersion: runtime.packageVersion,
          platform: nodeTarget.os,
          arch: nodeTarget.arch,
          electronVersion,
          entry: runtime.entry,
          addon: runtime.addon,
          files,
        };
    await writeFile(
      resolve(stagingRoot, RUNTIME_MANIFEST_NAME),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );

    await rm(runtimeRoot, { force: true, recursive: true });
    await rename(stagingRoot, runtimeRoot);
    return {
      staged: true,
      runtimeRoot,
      runtimeModules: runtime.runtimeModules,
      nativePackageName: runtime.nativePackageName,
      manifest,
    };
  } catch (error) {
    await rm(stagingRoot, { force: true, recursive: true });
    throw error;
  }
}

export async function stageWindowsCuaRuntimeAssets(options) {
  if (options?.electronPlatformName !== "win32") return { staged: false };
  return stageCuaNodeRuntimeAssets(options);
}
