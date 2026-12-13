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
