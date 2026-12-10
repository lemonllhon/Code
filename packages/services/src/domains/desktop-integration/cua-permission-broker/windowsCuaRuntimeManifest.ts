import { isAbsolute, win32 as windowsPath } from "node:path";

export const EXPECTED_CUA_PACKAGE_NAME = "@lcode/lcode-cua";
export const CUA_PACKAGE_JSON = "package.json";
export const PRODUCT_RUNTIME_MANIFEST = "runtime-manifest.json";
export const MAX_RUNTIME_FILES = 4096;

export type CuaNodePlatform = "linux" | "win32";

export interface RuntimeManifestFile {
  path: string;
  sha256: string;
}

export interface RuntimeManifest {
  schemaVersion: 1;
  packageName: typeof EXPECTED_CUA_PACKAGE_NAME;
  packageVersion: string;
  helperVersion?: string;
  sourceId?: string;
  platform: CuaNodePlatform;
  arch: NodeJS.Architecture;
  electronVersion?: string;
  entry: string;
  addon: string;
  files: RuntimeManifestFile[];
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function hasExactKeys(value: object, expectedKeys: readonly string[]): boolean {
  const actualKeys = Object.keys(value).sort();
  const sortedExpectedKeys = [...expectedKeys].sort();
  return (
    actualKeys.length === sortedExpectedKeys.length &&
    actualKeys.every((key, index) => key === sortedExpectedKeys[index])
  );
}

export function compareCanonicalPaths(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function isCanonicalRelativeArtifactPath(artifact: unknown): artifact is string {
  if (
    typeof artifact !== "string" ||
    !artifact ||
    artifact.length > 4096 ||
    artifact.includes("\\") ||
    isAbsolute(artifact) ||
    windowsPath.isAbsolute(artifact) ||
    windowsPath.normalize(artifact).replaceAll("\\", "/") !== artifact
  ) {
    return false;
  }
  return !artifact
    .split("/")
    .some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.endsWith(".") ||
        segment.endsWith(" ") ||
        /^(?:aux|con|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment) ||
        segment.includes(":") ||
        segment.includes("\0"),
    );
}

export function checkRuntimeManifestCompatibility(
  manifest: RuntimeManifest,
  expected: {
    platform: CuaNodePlatform;
    arch: NodeJS.Architecture;
    electronVersion?: string;
  },
): RuntimeManifestFile[] | undefined {
  const hashPattern = /^[0-9a-f]{64}$/u;
  // 修复依据：Windows/Linux Helper 迁移为 cua-helper 独立分支线上发行后，@crowecawcaw/xa11y
  // 基于 ABI 稳定的 Node-API（N-API），独立归档在 afterPack 原样嵌入且不能随桌面每次升级改写字节；
  // 因此同时接受独立发行清单（helperVersion + 64 位十六进制 sourceId）与旧版绑定 electronVersion 的清单。
  const isIndependentReleaseManifest = hasExactKeys(manifest, [
    "schemaVersion",
    "packageName",
    "packageVersion",
    "helperVersion",
    "sourceId",
    "platform",
    "arch",
    "entry",
    "addon",
    "files",
  ]);
  const isElectronBoundManifest = hasExactKeys(manifest, [
    "schemaVersion",
    "packageName",
    "packageVersion",
    "platform",
    "arch",
    "electronVersion",
    "entry",
    "addon",
    "files",
  ]);
  const identityCompatible = isIndependentReleaseManifest
    ? isNonEmptyTrimmedString(manifest.helperVersion) && hashPattern.test(manifest.sourceId ?? "")
    : isElectronBoundManifest &&
      typeof expected.electronVersion === "string" &&
      expected.electronVersion.length > 0 &&
      manifest.electronVersion === expected.electronVersion;
  const compatible =
    identityCompatible &&
    manifest.schemaVersion === 1 &&
    manifest.packageName === EXPECTED_CUA_PACKAGE_NAME &&
    isNonEmptyTrimmedString(manifest.packageVersion) &&
    manifest.platform === expected.platform &&
    (manifest.arch === "x64" || manifest.arch === "arm64") &&
    manifest.arch === expected.arch &&
    isCanonicalRelativeArtifactPath(manifest.entry) &&
    isCanonicalRelativeArtifactPath(manifest.addon) &&
    manifest.entry !== manifest.addon &&
    Array.isArray(manifest.files) &&
    manifest.files.length > 0 &&
    manifest.files.length <= MAX_RUNTIME_FILES;
  if (!compatible) return undefined;

  const declaredPaths = new Set<string>();
  const seenWindowsPaths = new Set<string>();
  let previousPath = "";
  for (const file of manifest.files) {
    const validFile =
      isPlainRecord(file) &&
      hasExactKeys(file, ["path", "sha256"]) &&
      isCanonicalRelativeArtifactPath(file.path) &&
      file.path !== PRODUCT_RUNTIME_MANIFEST &&
      hashPattern.test(file.sha256) &&
      (previousPath === "" || compareCanonicalPaths(previousPath, file.path) < 0) &&
      !seenWindowsPaths.has(file.path.toLowerCase());
    if (!validFile) return undefined;
    declaredPaths.add(file.path);
    seenWindowsPaths.add(file.path.toLowerCase());
    previousPath = file.path;
  }
  const expectedNativePackage =
    manifest.platform === "win32"
      ? `node_modules/@crowecawcaw/xa11y-win32-${manifest.arch}-msvc`
      : `node_modules/@crowecawcaw/xa11y-linux-${manifest.arch}-gnu`;
  const expectedNativeBinary =
    manifest.platform === "win32"
      ? `xa11y.win32-${manifest.arch}-msvc.node`
      : `xa11y.linux-${manifest.arch}-gnu.node`;
  const requiredFiles = [
    CUA_PACKAGE_JSON,
    manifest.entry,
    manifest.addon,
    "node_modules/@crowecawcaw/xa11y/package.json",
    "node_modules/@crowecawcaw/xa11y/index.js",
    "node_modules/@crowecawcaw/xa11y/native.js",
    `${expectedNativePackage}/package.json`,
    `${expectedNativePackage}/${expectedNativeBinary}`,
  ];
  return requiredFiles.every((path) => declaredPaths.has(path)) ? manifest.files : undefined;
}
