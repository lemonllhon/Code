import { opendir } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_TRACKED_FILES = 4096;
const isWindows = process.platform === "win32";

export const IGNORED_WATCH_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "build",
  "out",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "obj",
  "bin",
  ".dart_tool",
  ".gradle",
  ".idea",
  ".lcode",
  ".next",
  ".turbo",
]);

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

export function isIgnoredWatchPath(relPath: string): boolean {
  const parts = relPath.split(/[/\\]+/u);
  return parts.some((part) => part.length > 0 && IGNORED_WATCH_DIRS.has(part.toLowerCase()));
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

export async function collectKnownFiles(
  root: string,
  extensions: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<Set<string> | undefined> {
  const found = new Set<string>();
  const queue = [resolve(root)];
  while (queue.length) {
    signal.throwIfAborted();
    const dir = queue.shift()!;
    let handle;
    try {
      handle = await opendir(dir);
    } catch {
      return undefined;
    }
    try {
      for await (const entry of handle) {
        signal.throwIfAborted();
        if (IGNORED_WATCH_DIRS.has(entry.name.toLowerCase())) continue;
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) {
          queue.push(abs);
          if (queue.length > MAX_TRACKED_FILES) return undefined;
        } else if (entry.isFile() && extensions.has(extname(entry.name).toLowerCase())) {
          found.add(normalizeWatchPath(abs));
          if (found.size > MAX_TRACKED_FILES) return undefined;
        }
      }
    } catch {
      return undefined;
    }
  }
  return found;
}
