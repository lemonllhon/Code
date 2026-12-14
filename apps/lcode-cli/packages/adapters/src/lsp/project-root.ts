import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { InstalledLspServer } from "./server.js";

const MAX_CARGO_INSPECT_BYTES = 64 * 1024;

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

async function isCargoWorkspace(file: string) {
  try {
    const handle = await open(file, "r");
    try {
      const buffer = Buffer.alloc(MAX_CARGO_INSPECT_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return /^\s*\[workspace\]/m.test(buffer.subarray(0, bytesRead).toString("utf8"));
    } finally {
      await handle.close();
    }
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
): Promise<string> {
  const mode = server.projectRootMode;
  if (!mode) return workspaceRoot;
  const resolvedFile = resolve(workspaceRoot, filePath);
  if (!within(workspaceRoot, resolvedFile)) return workspaceRoot;
  const [canonicalRoot, canonicalFile] = await Promise.all([
    realpath(workspaceRoot).catch(() => undefined),
    realpath(resolvedFile).catch(() => undefined),
  ]);
  if (!canonicalRoot || !canonicalFile || !within(canonicalRoot, canonicalFile)) {
    return workspaceRoot;
  }
  const chain = await ancestorsWithin(canonicalRoot, canonicalFile);
  if (mode === "rust") {
    let nearest: string | undefined;
    let workspace: string | undefined;
    for (const dir of chain) {
      const manifest = join(dir, "Cargo.toml");
      if (!(await isRegularFile(manifest))) continue;
      nearest ??= dir;
      if (await isCargoWorkspace(manifest)) workspace = dir;
    }
    return workspace ?? nearest ?? canonicalRoot;
  }
  if (mode === "go") {
    let nearestMod: string | undefined;
    let highestWork: string | undefined;
    for (const dir of chain) {
      if (await isRegularFile(join(dir, "go.work"))) highestWork = dir;
      if (!nearestMod && (await isRegularFile(join(dir, "go.mod")))) nearestMod = dir;
    }
    return highestWork ?? nearestMod ?? canonicalRoot;
  }
  for (const dir of chain) {
    if (
      (await isRegularFile(join(dir, "compile_commands.json"))) ||
      (await isRegularFile(join(dir, "build", "compile_commands.json"))) ||
      (await isRegularFile(join(dir, "compile_flags.txt")))
    ) {
      return dir;
    }
  }
  return canonicalRoot;
}

const MAX_GO_MANIFEST_BYTES = 64 * 1024;

function isLocalGoReplaceTarget(target: string): boolean {
  return (
    target.startsWith("./") ||
    target.startsWith("../") ||
    target.startsWith(".\\") ||
    target.startsWith("..\\") ||
    isAbsolute(target)
  );
}

/**
 * 检查 Go 模块（go.mod / go.work）是否存在指向授权工作区外部的本地 replace；
 * 若存在越出可信根的本地替换，复用槽位无法监视外部目录，须保守退回单次进程。
 */
export async function hasExternalGoReplace(
  connectionRoot: string,
  workspaceRoot: string,
): Promise<boolean> {
  const canonicalWorkspace = await realpath(workspaceRoot).catch(() => resolve(workspaceRoot));
  for (const name of ["go.work", "go.mod"]) {
    const manifestPath = join(connectionRoot, name);
    if (!(await isRegularFile(manifestPath))) continue;
    let text: string;
    try {
      const handle = await open(manifestPath, "r");
      try {
        const buffer = Buffer.alloc(MAX_GO_MANIFEST_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        text = buffer.subarray(0, bytesRead).toString("utf8");
      } finally {
        await handle.close();
      }
    } catch {
      return true;
    }
    let inReplaceBlock = false;
    for (const rawLine of text.split(/\r?\n/u)) {
      const line = rawLine.replace(/\/\/.*$/u, "").trim();
      if (!line) continue;
      if (/^replace\s*\($/u.test(line)) {
        inReplaceBlock = true;
        continue;
      }
      if (inReplaceBlock && line === ")") {
        inReplaceBlock = false;
        continue;
      }
      const body = inReplaceBlock
        ? line
        : line.startsWith("replace ")
          ? line.slice("replace ".length).trim()
          : "";
      if (!body) continue;
      const arrow = body.indexOf("=>");
      if (arrow === -1) continue;
      const rhs = body.slice(arrow + 2).trim();
      const rawTarget = rhs.startsWith('"')
        ? rhs.slice(1, rhs.indexOf('"', 1))
        : (rhs.split(/\s+/u)[0] ?? "");
      if (!rawTarget || !isLocalGoReplaceTarget(rawTarget)) continue;
      const resolvedTarget = resolve(connectionRoot, rawTarget);
      const canonicalTarget = await realpath(resolvedTarget).catch(() => resolvedTarget);
      if (
        !within(canonicalWorkspace, resolvedTarget) ||
        !within(canonicalWorkspace, canonicalTarget)
      ) {
        return true;
      }
    }
  }
  return false;
}
