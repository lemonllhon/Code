import { lstat, opendir } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
  "go.mod",
  "go.sum",
  "go.work",
  "go.work.sum",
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

export function normalizeWatchPath(filePath: string): string {
  const resolved = resolve(filePath);
  return isWindows ? resolved.toLowerCase() : resolved;
}

export function relativeWithinWatchRoot(root: string, target: string): string | undefined {
  const rel = relative(normalizeWatchPath(root), normalizeWatchPath(target));
  if (rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))) {
    return rel;
  }
  return undefined;
}

export interface WorkspaceWatchSnapshot {
  dirs: Set<string>;
  dirsTruncated: boolean;
  files?: Set<string>;
}

export async function collectWorkspaceSnapshot(
  root: string,
  extensions: ReadonlySet<string>,
  ignoredDirs: ReadonlySet<string>,
  collectFiles: boolean,
  signal: AbortSignal,
): Promise<WorkspaceWatchSnapshot> {
  const dirs = new Set<string>();
  const files = collectFiles ? new Set<string>() : undefined;
  let dirsTruncated = false;
  let filesTruncated = false;
  const queue = [resolve(root)];
  while (queue.length) {
    signal.throwIfAborted();
    const dir = queue.shift()!;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      return { dirs, dirsTruncated: true, files: undefined };
    }
    try {
      for await (const entry of handle) {
        signal.throwIfAborted();
        if (ignoredDirs.has(entry.name.toLowerCase())) continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (dirs.size < MAX_TRACKED_DIRS) {
            dirs.add(normalizeWatchPath(abs));
            queue.push(abs);
          } else {
            dirsTruncated = true;
            filesTruncated = true;
          }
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
      return { dirs, dirsTruncated: true, files: undefined };
    }
  }
  return {
    dirs,
    dirsTruncated,
    files: files && !filesTruncated ? files : undefined,
  };
}
