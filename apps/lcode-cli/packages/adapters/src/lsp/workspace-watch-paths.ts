import { opendir } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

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

export function isIgnoredWatchPath(
  relPath: string,
  ignoredDirs: ReadonlySet<string> = COMMON_IGNORED_DIRS,
): boolean {
  const parts = relPath.split(/[/\\]+/u);
  return parts.some((part) => part.length > 0 && ignoredDirs.has(part.toLowerCase()));
}

/** 识别 node_modules 中的类型声明与包元数据变更，避免大型依赖目录拖慢启动遍历的同时拦截类型更新。 */
export function isNodeModulesTypePath(relPath: string): boolean {
  const parts = relPath.split(/[/\\]+/u).filter(Boolean);
  if (!parts.some((part) => part.toLowerCase() === "node_modules")) return false;
  const leaf = parts.at(-1)?.toLowerCase() ?? "";
  return (
    leaf === "package.json" ||
    leaf.endsWith(".d.ts") ||
    leaf.endsWith(".d.mts") ||
    leaf.endsWith(".d.cts")
  );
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
