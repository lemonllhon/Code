import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getCachedVolumeCaseSensitive, normalizeDarwinAliasPath } from "./uri-key.js";
import {
  hasRootComposerVendorLayout,
  inspectComposerManifest,
  isComposerVendorPath,
  isIgnoredWatchPrefix,
  normalizeWatchPrefix,
} from "./workspace-watch-composer.js";

export { isComposerVendorPath, isIgnoredWatchPrefix, normalizeWatchPrefix };

const MAX_TRACKED_FILES = 4096;
const MAX_TRACKED_DIRS = 4096;
const isWindows = process.platform === "win32";

/**
 * 仅包含跨语言恒定非源码的 VCS / 依赖 / IDE 目录；
 * 不再全局忽略 bin/build/dist/out/target/obj/coverage，避免 Go 的 bin/ 或 C# 的 build/ 源码包被误过滤。
 */
export const COMMON_IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".lcode",
  ".idea",
  ".next",
  ".turbo",
]);

export function buildWatchIgnoredDirs(extra?: readonly string[]): ReadonlySet<string> {
  if (!extra?.length) return COMMON_IGNORED_DIRS;
  const merged = new Set(COMMON_IGNORED_DIRS);
  for (const dir of extra) {
    const normalized = dir.trim().toLowerCase();
    if (normalized) merged.add(normalized);
  }
  return merged;
}

const GO_MANIFEST_FILENAMES = new Set(["go.mod", "go.sum", "go.work", "go.work.sum"]);

const MANIFEST_FILENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "tsconfig.json",
  "jsconfig.json",
  "pyproject.toml",
  "pyrightconfig.json",
  "setup.py",
  "setup.cfg",
  "requirements.txt",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "pipfile",
  "pipfile.lock",
  ...GO_MANIFEST_FILENAMES,
  "cargo.toml",
  "cargo.lock",
  "rust-toolchain",
  "rust-toolchain.toml",
  "compile_commands.json",
  "compile_flags.txt",
  "cmakelists.txt",
  "meson.build",
  "composer.json",
  "composer.lock",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
  "gradle.properties",
  ".classpath",
  ".project",
  "global.json",
  "directory.build.props",
  "directory.build.targets",
  "directory.packages.props",
  "packages.lock.json",
  "nuget.config",
  "pubspec.yaml",
  "pubspec.lock",
  "analysis_options.yaml",
]);

const MANIFEST_EXTENSIONS = new Set([
  ".csproj",
  ".sln",
  ".slnx",
  ".fsproj",
  ".vbproj",
  ".props",
  ".targets",
]);

/**
 * 仅 Windows 提供经实测验证的内核即时单句柄递归 fs.watch（ReadDirectoryChangesW）；
 * macOS FSEvents 存在合批延迟且未真机验证，Linux 无原生单句柄递归监视，故二者维持保守单次策略。
 */
export function supportsRecursiveWatch(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "win32";
}

// TS 会向上查找共享依赖，但根内监视器看不到上层包的安装和替换。
// 只检查固定入口本身，不遍历或跟随链接；不能确认缺失时按监视范围不足处理。
export async function hasAncestorNodeModules(root: string, signal: AbortSignal): Promise<boolean> {
  let dir = root;
  while (dirname(dir) !== dir) {
    signal.throwIfAborted();
    dir = dirname(dir);
    try {
      await lstat(join(dir, "node_modules"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    }
  }
  return false;
}

export function isIgnoredWatchPath(
  relPath: string,
  ignoredDirs: ReadonlySet<string> = COMMON_IGNORED_DIRS,
): boolean {
  const parts = relPath.split(/[/\\]+/u);
  return parts.some((part) => part.length > 0 && ignoredDirs.has(part.toLowerCase()));
}

const NODE_MODULES_CACHE_DIRS = new Set([
  ".cache",
  ".vite",
  ".tmp",
  ".turbo",
  ".parcel-cache",
  ".nuxt",
  ".astro",
]);

const NODE_MODULES_SOURCE_EXTENSIONS = new Set([
  ".json",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".vue",
]);

/**
 * 识别 node_modules 中的类型声明、包元数据、源码类型入口以及整包目录替换/迁入/移出事件：
 * - 跳过 node_modules/.cache 等构建缓存噪音；
 * - 覆盖整包目录重命名（eventType === "rename" 或无扩展名目录路径）以及 .d.ts / .ts / package.json 等入口修改。
 */
export function isNodeModulesTypePath(relPath: string, eventType?: string): boolean {
  const parts = relPath.split(/[/\\]+/u).filter(Boolean);
  const nmIndex = parts.findIndex((part) => part.toLowerCase() === "node_modules");
  if (nmIndex === -1) return false;
  for (let i = nmIndex + 1; i < parts.length; i++) {
    const part = parts[i]!.toLowerCase();
    if (NODE_MODULES_CACHE_DIRS.has(part) || part === ".eslintcache") return false;
  }
  if (eventType === "rename") return true;
  const leaf = parts.at(-1)?.toLowerCase() ?? "";
  const ext = extname(leaf);
  if (!ext) return true;
  return NODE_MODULES_SOURCE_EXTENSIONS.has(ext);
}

export function isManifestPath(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  if (MANIFEST_FILENAMES.has(name)) return true;
  if (/^(?:ts|js)config(?:\.[^.]+)?\.json$/u.test(name)) return true;
  return MANIFEST_EXTENSIONS.has(extname(name));
}

export function normalizeWatchPath(filePath: string, caseSensitive?: boolean): string {
  const resolved = normalizeDarwinAliasPath(resolve(filePath));
  const sensitive = caseSensitive ?? (isWindows ? false : getCachedVolumeCaseSensitive(resolved));
  return sensitive ? resolved : resolved.toLowerCase();
}

export function relativeWithinWatchRoot(
  root: string,
  target: string,
  caseSensitive?: boolean,
): string | undefined {
  const resolvedRoot = normalizeDarwinAliasPath(resolve(root));
  const sensitive =
    caseSensitive ?? (isWindows ? false : getCachedVolumeCaseSensitive(resolvedRoot));
  const normRoot = normalizeWatchPath(root, sensitive);
  const normTarget = normalizeWatchPath(target, sensitive);
  if (sensitive) {
    const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
    if (normTarget !== normRoot && !normTarget.startsWith(prefix)) return undefined;
  }
  const rel = relative(normRoot, normTarget);
  if (rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))) {
    return rel;
  }
  return undefined;
}

const GO_VCS_IGNORED_DIRS = new Set([".git", ".lcode"]);

// 通用忽略目录不进快照，但 replace/use 可直接指向其中的包。仅靠 embed 的结构事件会漏掉
// 原地改写的普通源码；vendor/modules.txt 的首行变化也能单独切换 Go 的默认依赖来源。
export function isGoDependencyContentPath(relPath: string): boolean {
  const dirs = relPath.toLowerCase().split(/[/\\]+/u);
  const leaf = dirs.pop()!;
  if (dirs.some((dir) => GO_VCS_IGNORED_DIRS.has(dir))) return false;
  if (leaf === "modules.txt" && dirs.at(-1) === "vendor") return true;
  if (!dirs.some((dir) => COMMON_IGNORED_DIRS.has(dir))) return false;
  return (
    GO_MANIFEST_FILENAMES.has(leaf) ||
    (leaf.endsWith(".go") && !leaf.startsWith("_") && !leaf.startsWith("."))
  );
}

/**
 * 识别 Go `//go:embed` 潜在资源路径：
 * - 仅跳过 `.git`/`.lcode` 目录段（不误伤嵌入的 `node_modules`/`.next`/`.turbo`/`.idea` 或同名末级文件）；
 * - 覆盖任意非 `.go` 资源文件以及 gopls 忽略构建但可被 embed 的非构建 `.go` 文件（`_*`/`.*`/`testdata/**`）。
 */
export function isGoEmbedResourcePath(relPath: string, eventType?: string): boolean {
  if (eventType === "change") return false;
  const parts = relPath.split(/[/\\]+/u).filter(Boolean);
  if (!parts.length) return false;
  if (parts.length === 1 && GO_VCS_IGNORED_DIRS.has(parts[0]!.toLowerCase())) return false;
  for (let i = 0; i < parts.length - 1; i++) {
    if (GO_VCS_IGNORED_DIRS.has(parts[i]!.toLowerCase())) return false;
  }
  const leaf = parts.at(-1)!;
  const ext = extname(leaf).toLowerCase();
  if (ext !== ".go") return true;
  if (leaf.startsWith("_") || leaf.startsWith(".")) return true;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    // 通用忽略目录不进入快照，但 node_modules/app/a.go 仍可被显式嵌入；
    // 须在通用过滤前处理增删，且不能越过上面的 .git/.lcode 排除规则。
    const name = seg.toLowerCase();
    if (
      COMMON_IGNORED_DIRS.has(name) ||
      name === "testdata" ||
      seg.startsWith("_") ||
      seg.startsWith(".")
    ) {
      return true;
    }
  }
  return false;
}

export interface WorkspaceWatchSnapshot {
  dirs: Set<string>;
  dirsTruncated: boolean;
  files?: Set<string>;
  composerVendorPrefixes?: string[];
  hasExternalComposerDep?: boolean;
}

export interface WorkspaceWatchSnapshotOptions {
  serverRoot?: string;
  ignoredPaths?: readonly string[];
  watchComposerVendorTypes?: boolean;
}

export async function collectWorkspaceSnapshot(
  root: string,
  extensions: ReadonlySet<string>,
  ignoredDirs: ReadonlySet<string>,
  collectFiles: boolean,
  signal: AbortSignal,
  options?: WorkspaceWatchSnapshotOptions,
): Promise<WorkspaceWatchSnapshot> {
  const resolvedRoot = resolve(root);
  const canonicalRoot = options?.watchComposerVendorTypes
    ? await realpath(resolvedRoot).catch(() => resolvedRoot)
    : resolvedRoot;
  const serverRoot = options?.serverRoot ? resolve(options.serverRoot) : resolvedRoot;
  const ignoredPaths = options?.ignoredPaths;
  const composerVendorSet = new Set<string>();
  let hasExternalComposerDep = false;

  if (options?.watchComposerVendorTypes) {
    const rootComposer = join(canonicalRoot, "composer.json");
    const hasRootComposer = await lstat(rootComposer).then(
      (info) => info.isFile(),
      () => false,
    );
    if (hasRootComposer) {
      const inspected = await inspectComposerManifest(rootComposer, canonicalRoot);
      if (inspected.vendorPrefix) composerVendorSet.add(inspected.vendorPrefix);
      if (inspected.hasExternalPathRepo) hasExternalComposerDep = true;
    } else if (await hasRootComposerVendorLayout(canonicalRoot)) {
      composerVendorSet.add("vendor");
    }
  }

  const dirs = new Set<string>();
  const files = collectFiles ? new Set<string>() : undefined;
  let dirsTruncated = false;
  let filesTruncated = false;
  const queue = [resolvedRoot];
  while (queue.length) {
    signal.throwIfAborted();
    const dir = queue.shift()!;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      return {
        dirs,
        dirsTruncated: true,
        files: undefined,
        composerVendorPrefixes: [...composerVendorSet],
        hasExternalComposerDep,
      };
    }
    const pendingDirs: Array<{ name: string; abs: string }> = [];
    try {
      for await (const entry of handle) {
        signal.throwIfAborted();
        const abs = join(dir, entry.name);
        if (
          options?.watchComposerVendorTypes &&
          dir !== resolvedRoot &&
          entry.isFile() &&
          entry.name.toLowerCase() === "composer.json"
        ) {
          const inspected = await inspectComposerManifest(abs, canonicalRoot);
          if (inspected.vendorPrefix) composerVendorSet.add(inspected.vendorPrefix);
          if (inspected.hasExternalPathRepo) hasExternalComposerDep = true;
        }
        if (entry.isDirectory()) {
          if (ignoredDirs.has(entry.name.toLowerCase())) continue;
          pendingDirs.push({ name: entry.name, abs });
        } else if (
          files &&
          !filesTruncated &&
          entry.isFile() &&
          extensions.has(extname(entry.name).toLowerCase())
        ) {
          files.add(normalizeWatchPath(abs));
          if (files.size > MAX_TRACKED_FILES) filesTruncated = true;
        }
      }
    } catch {
      return {
        dirs,
        dirsTruncated: true,
        files: undefined,
        composerVendorPrefixes: [...composerVendorSet],
        hasExternalComposerDep,
      };
    }
    const vendorPrefixes = composerVendorSet.size ? [...composerVendorSet] : undefined;
    for (const child of pendingDirs) {
      if (ignoredPaths?.length) {
        const relServer = relativeWithinWatchRoot(serverRoot, child.abs);
        if (relServer && isIgnoredWatchPrefix(relServer, ignoredPaths)) continue;
      }
      if (vendorPrefixes) {
        const relRoot = relativeWithinWatchRoot(resolvedRoot, child.abs);
        if (relRoot && isIgnoredWatchPrefix(relRoot, vendorPrefixes)) continue;
      }
      if (dirs.size < MAX_TRACKED_DIRS) {
        dirs.add(normalizeWatchPath(child.abs));
        queue.push(child.abs);
      } else {
        dirsTruncated = true;
        filesTruncated = true;
      }
    }
  }
  return {
    dirs,
    dirsTruncated,
    files: files && !filesTruncated ? files : undefined,
    composerVendorPrefixes: [...composerVendorSet],
    hasExternalComposerDep,
  };
}
