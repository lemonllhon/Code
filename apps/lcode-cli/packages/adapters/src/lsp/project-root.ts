import { lstat, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isCargoWorkspace, locateCargoWorkspace } from "./cargo-workspace.js";
import type { InstalledLspServer } from "./server.js";

function within(root: string, candidate: string) {
  const rel = relative(root, candidate);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

async function isRegularFile(path: string) {
  try {
    const info = await lstat(path);
    return info.isFile() && (await realpath(path)) === path;
  } catch {
    return false;
  }
}

/** 校验工作区可信根内的普通文件或指向工作区根内普通文件的安全软链接（用于 compile_commands.json 等编译数据库）。 */
async function isTrustedFile(path: string, canonicalRoot: string) {
  try {
    const info = await lstat(path);
    if (info.isFile()) return (await realpath(path)) === path;
    if (!info.isSymbolicLink()) return false;
    // 只允许文件链接，避免目录已改向根外、末级链接又指回根内时把越界目录交给 clangd。
    const parent = dirname(path);
    if ((await realpath(parent)) !== parent) return false;
    const real = await realpath(path);
    return within(canonicalRoot, real) && (await stat(real)).isFile();
  } catch {
    return false;
  }
}

async function ancestorsWithin(root: string, file: string) {
  const result: string[] = [];
  for (let dir = dirname(file); within(root, dir); dir = dirname(dir)) {
    const actual = await realpath(dir).catch(() => undefined);
    if (!actual || actual !== dir) break;
    result.push(dir);
    if (!relative(root, dir)) break;
  }
  return result;
}

/**
 * 在可信工作区根内向上定位子工程根（例如 monorepo 下的 crates/lcode-execd）。
 * 绝不越出可信根或跟随符号链接；找不到时回退工作区根。
 */
export async function resolveServerProjectRoot(
  workspaceRoot: string,
  filePath: string,
  server: InstalledLspServer,
  signal?: AbortSignal,
  trustedRoot?: string,
): Promise<string> {
  const mode = server.projectRootMode;
  if (!mode) return workspaceRoot;
  const resolvedFile = resolve(workspaceRoot, filePath);
  if (!isAbsolute(filePath) && !within(workspaceRoot, resolvedFile)) return workspaceRoot;
  const [canonicalRoot, canonicalFile] = await Promise.all([
    realpath(workspaceRoot).catch(() => undefined),
    realpath(resolvedFile).catch(() => undefined),
  ]);
  if (
    !canonicalRoot ||
    !canonicalFile ||
    (trustedRoot && relative(trustedRoot, canonicalRoot)) ||
    !within(canonicalRoot, canonicalFile)
  ) {
    return workspaceRoot;
  }
  const chain = await ancestorsWithin(canonicalRoot, canonicalFile);
  if (mode === "rust") {
    let nearest: string | undefined;
    signal?.throwIfAborted();
    for (const dir of chain) {
      const manifest = join(dir, "Cargo.toml");
      if (!(await isRegularFile(manifest))) continue;
      if (server.cargoPath) {
        if (dir === canonicalRoot) return dir;
        const path = await locateCargoWorkspace(server, manifest, signal);
        signal?.throwIfAborted();
        if (
          path &&
          isAbsolute(path) &&
          within(canonicalRoot, path) &&
          path === join(dirname(path), "Cargo.toml") &&
          (await isRegularFile(path))
        ) {
          return dirname(path);
        }
        return dir;
      }
      nearest ??= dir;
      if (await isCargoWorkspace(manifest)) return dir;
    }
    return nearest ?? canonicalRoot;
  }
  if (mode === "go") {
    let nearestMod: string | undefined;
    for (const dir of chain) {
      // 根因：此前 highestWork 无条件被外层覆盖，嵌套 go.work 时会选中外层工作区而与原生 go list/go build 冲突。
      // 修复依据：与 Go 工具链 findWorkspaceFile 一致，自目标文件向上命中最近一个 go.work 即返回。
      if (await isRegularFile(join(dir, "go.work"))) return dir;
      if (!nearestMod && (await isRegularFile(join(dir, "go.mod")))) nearestMod = dir;
    }
    return nearestMod ?? canonicalRoot;
  }
  if (mode === "java") {
    // 根因：多模块 Maven 工程每个子模块均带 pom.xml，若停在内层子模块会导致跨模块源码与实现类漏报。
    // Maven 取最外层聚合根。独立 Gradle 工程可能嵌在另一构建中，外层脚本不能覆盖最近的设置根。
    let highestPom: string | undefined;
    let highestGradle: string | undefined;
    for (const dir of chain) {
      signal?.throwIfAborted();
      if (await isRegularFile(join(dir, "pom.xml"))) highestPom = dir;
      if (highestPom) continue;
      if (
        (await isRegularFile(join(dir, "settings.gradle"))) ||
        (await isRegularFile(join(dir, "settings.gradle.kts")))
      )
        // 独立 Gradle 工程可能位于 Maven 仓库内，继续向外查找会让父 POM 抢占该工程。
        return dir;
      if (
        (await isRegularFile(join(dir, "build.gradle"))) ||
        (await isRegularFile(join(dir, "build.gradle.kts")))
      ) {
        highestGradle = dir;
      }
    }
    return highestPom ?? highestGradle ?? canonicalRoot;
  }
  for (const dir of chain) {
    if (
      (await isTrustedFile(join(dir, "compile_commands.json"), canonicalRoot)) ||
      (await isTrustedFile(join(dir, "build", "compile_commands.json"), canonicalRoot)) ||
      (await isTrustedFile(join(dir, ".cache", "compile_commands.json"), canonicalRoot)) ||
      (await isTrustedFile(join(dir, "compile_flags.txt"), canonicalRoot))
    ) {
      return dir;
    }
  }
  return canonicalRoot;
}

/** 若 clangd 工程根仅在 .cache/ 下存在编译数据库，返回该目录以透传 --compile-commands-dir。 */
export async function resolveClangdCompileCommandsDir(
  serverRoot: string,
  canonicalRoot: string = serverRoot,
): Promise<string | undefined> {
  // 以读源码时固定的规范根为界，不能重新解析并信任排队期间改向的工作区链接。
  if (!within(canonicalRoot, serverRoot)) return undefined;
  if (
    (await isTrustedFile(join(serverRoot, "compile_commands.json"), canonicalRoot)) ||
    (await isTrustedFile(join(serverRoot, "build", "compile_commands.json"), canonicalRoot))
  ) {
    return undefined;
  }
  const cacheDir = join(serverRoot, ".cache");
  if (await isTrustedFile(join(cacheDir, "compile_commands.json"), canonicalRoot)) {
    return cacheDir;
  }
  return undefined;
}

/** 只读检查授权工作区上层是否存在 go.work（不读内容、不跟随链接）；无法排除时保守返回 true。 */
async function hasAncestorGoWork(canonicalWorkspace: string): Promise<boolean> {
  let dir = canonicalWorkspace;
  while (dirname(dir) !== dir) {
    dir = dirname(dir);
    try {
      await lstat(join(dir, "go.work"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true;
    }
  }
  return false;
}

const MAX_GO_MANIFEST_BYTES = 256 * 1024;
const MAX_GO_WORK_MODULES = 64;

function isLocalGoReplaceTarget(target: string): boolean {
  return (
    target === "." ||
    target === ".." ||
    target.startsWith("./") ||
    target.startsWith("../") ||
    target.startsWith(".\\") ||
    target.startsWith("..\\") ||
    isAbsolute(target)
  );
}

function stripGoComment(rawLine: string): string {
  let quote: '"' | "`" | undefined;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "/" && rawLine[i + 1] === "/") {
      return rawLine.slice(0, i).trim();
    }
  }
  return rawLine.trim();
}

function parseGoPathToken(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("`")) {
    const q = trimmed[0]!;
    const end = trimmed.indexOf(q, 1);
    return end > 1 ? trimmed.slice(1, end) : "";
  }
  return trimmed.split(/\s+/u)[0] ?? "";
}

async function readBoundedGoManifest(manifestPath: string): Promise<string | null> {
  try {
    const handle = await open(manifestPath, "r");
    try {
      const buffer = Buffer.allocUnsafe(MAX_GO_MANIFEST_BYTES + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      // 超过读取上限时无法完整确认后续是否包含外部 replace/use，须保守关闭复用。
      if (total > MAX_GO_MANIFEST_BYTES) return null;
      return buffer.subarray(0, total).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * 检查 Go 工程（go.work 及其全部 use 子模块 go.mod，或单模块 go.mod）是否存在越出授权工作区根的本地依赖：
 * - 覆盖制表符分隔（`replace\t...`）、紧凑括号（`replace(`）与引号路径；
 * - 清单体积超限、读取失败或子模块越界时一律返回 true，由槽位保守退回单次进程。
 */
export async function hasExternalGoReplace(
  connectionRoot: string,
  workspaceRoot: string,
): Promise<boolean> {
  const canonicalWorkspace = await realpath(workspaceRoot).catch(() => resolve(workspaceRoot));
  const canonicalConnectionRoot = await realpath(connectionRoot).catch(() =>
    resolve(connectionRoot),
  );
  const withinWorkspace = async (baseDir: string, rawTarget: string): Promise<boolean> => {
    const resolvedTarget = resolve(baseDir, rawTarget);
    const canonicalTarget = await realpath(resolvedTarget).catch(() => resolvedTarget);
    return (
      within(canonicalWorkspace, resolvedTarget) && within(canonicalWorkspace, canonicalTarget)
    );
  };

  const queue: Array<{ path: string; isWork: boolean }> = [];
  const seen = new Set<string>();
  const enqueue = (manifestPath: string, isWork: boolean): boolean => {
    const key = resolve(manifestPath);
    if (seen.has(key)) return true;
    if (seen.size >= MAX_GO_WORK_MODULES + 2) return false;
    seen.add(key);
    queue.push({ path: key, isWork });
    return true;
  };

  const rootWork = join(canonicalConnectionRoot, "go.work");
  const hasRootWork = await isRegularFile(rootWork);
  if (hasRootWork) enqueue(rootWork, true);
  else if (await hasAncestorGoWork(canonicalWorkspace)) return true;
  const rootMod = join(canonicalConnectionRoot, "go.mod");
  if (await isRegularFile(rootMod)) enqueue(rootMod, false);

  while (queue.length > 0) {
    const current = queue.shift()!;
    const text = await readBoundedGoManifest(current.path);
    if (text === null) return true;
    const baseDir = dirname(current.path);
    let blockKind: "replace" | "use" | undefined;

    for (const rawLine of text.split(/\r?\n/u)) {
      const line = stripGoComment(rawLine);
      if (!line) continue;
      if (blockKind) {
        if (line === ")") {
          blockKind = undefined;
          continue;
        }
        const activeKind = blockKind;
        const closesBlock = line.endsWith(")");
        const entry = closesBlock ? line.slice(0, -1).trim() : line;
        if (closesBlock) blockKind = undefined;
        if (!entry) continue;
        if (activeKind === "use") {
          const useTarget = parseGoPathToken(entry);
          if (useTarget) {
            if (!(await withinWorkspace(baseDir, useTarget))) return true;
            const childMod = join(resolve(baseDir, useTarget), "go.mod");
            if ((await isRegularFile(childMod)) && !enqueue(childMod, false)) return true;
          }
        } else {
          const arrow = entry.indexOf("=>");
          if (arrow !== -1) {
            const target = parseGoPathToken(entry.slice(arrow + 2));
            if (
              target &&
              isLocalGoReplaceTarget(target) &&
              !(await withinWorkspace(baseDir, target))
            )
              return true;
          }
        }
        continue;
      }
      const blockMatch = /^(replace|use)\s*\(\s*(.*)$/u.exec(line);
      if (blockMatch) {
        const kind = blockMatch[1] as "replace" | "use";
        const inlineRest = blockMatch[2]!.trim();
        if (!inlineRest) {
          blockKind = kind;
          continue;
        }
        const inner = inlineRest.endsWith(")") ? inlineRest.slice(0, -1).trim() : inlineRest;
        if (!inlineRest.endsWith(")")) blockKind = kind;
        if (!inner) continue;
        if (kind === "use") {
          const useTarget = parseGoPathToken(inner);
          if (useTarget) {
            if (!(await withinWorkspace(baseDir, useTarget))) return true;
            const childMod = join(resolve(baseDir, useTarget), "go.mod");
            if ((await isRegularFile(childMod)) && !enqueue(childMod, false)) return true;
          }
        } else {
          const arrow = inner.indexOf("=>");
          if (arrow !== -1) {
            const target = parseGoPathToken(inner.slice(arrow + 2));
            if (
              target &&
              isLocalGoReplaceTarget(target) &&
              !(await withinWorkspace(baseDir, target))
            )
              return true;
          }
        }
        continue;
      }
      const singleMatch = /^(replace|use)(?:\s+)(.+)$/u.exec(line);
      if (!singleMatch) continue;
      const kind = singleMatch[1] as "replace" | "use";
      const body = singleMatch[2]!.trim();
      if (kind === "use" && current.isWork) {
        const useTarget = parseGoPathToken(body);
        if (!useTarget) continue;
        if (!(await withinWorkspace(baseDir, useTarget))) return true;
        const childMod = join(resolve(baseDir, useTarget), "go.mod");
        if ((await isRegularFile(childMod)) && !enqueue(childMod, false)) return true;
      } else if (kind === "replace") {
        const arrow = body.indexOf("=>");
        if (arrow === -1) continue;
        const target = parseGoPathToken(body.slice(arrow + 2));
        if (target && isLocalGoReplaceTarget(target) && !(await withinWorkspace(baseDir, target)))
          return true;
      }
    }
  }
  return false;
}
