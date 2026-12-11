import { createHash } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  DIRECTORY_RULE_INHERIT_MARKER,
  type DirectoryInstruction,
  type InstructionProjectFacts,
} from "../domains/extensions/instructionFileContract.js";

export const MAX_DIRECTORY_INSTRUCTION_BYTES = 100 * 1024;
const projectFiles = [
  "package.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "Cargo.toml",
  "pyproject.toml",
  "requirements.txt",
  "pom.xml",
  "build.gradle",
  "go.mod",
  "Makefile",
  "docker-compose.yml",
  "Dockerfile",
] as const;

export function personalInstructionPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.HOME?.trim() || env.USERPROFILE?.trim() || homedir(), ".lcode", "AGENTS.md");
}

export async function findInstructionProjectRoot(startDir: string): Promise<string | null> {
  for (let current = resolve(startDir); current !== dirname(current); current = dirname(current)) {
    if (await stat(join(current, ".git")).catch(() => null)) return current;
  }
  return null;
}

export async function findWorkspaceInstructionFile(
  startDir: string,
  projectRoot: string | null,
  priorityFiles: readonly string[],
): Promise<{ filePath: string; fileName: string } | undefined> {
  for (let current = resolve(startDir); ; current = dirname(current)) {
    for (const fileName of priorityFiles) {
      const filePath = join(current, fileName);
      if ((await stat(filePath).catch(() => null))?.isFile()) return { filePath, fileName };
    }
    if (current === projectRoot || current === dirname(current)) return undefined;
  }
}

const missing = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException | undefined)?.code ?? "");

function contains(root: string, path: string): boolean {
  const child = relative(root, path);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`);
}

async function optionalStat(path: string) {
  try {
    return await stat(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

async function readBounded(path: string) {
  const handle = await open(path, "r");
  try {
    const bytes = Buffer.alloc(MAX_DIRECTORY_INSTRUCTION_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const read = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (!read.bytesRead) break;
      bytesRead += read.bytesRead;
    }
    return {
      bytes: bytes.subarray(0, Math.min(bytesRead, MAX_DIRECTORY_INSTRUCTION_BYTES)),
      truncated: bytesRead > MAX_DIRECTORY_INSTRUCTION_BYTES,
    };
  } finally {
    await handle.close();
  }
}

async function inScopeFile(path: string, root: string): Promise<string | undefined> {
  if (!(await optionalStat(path))?.isFile()) return;
  const actual = await realpath(path);
  if (!contains(root, actual)) throw new Error("Rule or project file leaves its directory scope");
  return actual;
}

export async function detectInstructionProjectFacts(
  root: string,
): Promise<InstructionProjectFacts | undefined> {
  const files = (
    await Promise.all(
      projectFiles.map(async (name) => {
        try {
          return (await inScopeFile(join(root, name), root)) ? name : undefined;
        } catch {
          // 一个不可读的候选不掩盖其它已经核实的事实。
          return undefined;
        }
      }),
    )
  ).filter((name) => name !== undefined);
  if (!files.length) return;
  const packageManager = files.includes("pnpm-lock.yaml")
    ? "pnpm"
    : files.includes("yarn.lock")
      ? "yarn"
      : files.includes("bun.lock") || files.includes("bun.lockb")
        ? "bun"
        : files.includes("package-lock.json")
          ? "npm"
          : undefined;
  let scripts: string[] = [];
  if (files.includes("package.json")) {
    try {
      const path = await inScopeFile(join(root, "package.json"), root);
      if (path) {
        const { bytes, truncated } = await readBounded(path);
        const parsed = truncated ? undefined : JSON.parse(bytes.toString("utf8"))?.scripts;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          scripts = Object.entries(parsed)
            .filter(
              ([key, command]) => /^[\w:@./-]{1,120}$/u.test(key) && typeof command === "string",
            )
            .map(([key]) => key)
            .sort()
            .slice(0, 32);
      }
    } catch {
      // 只公布能从清单验证的脚本名；清单坏了仍可显示锁文件等事实。
    }
  }
  return { root, packageManager, scripts, files };
}

/** boundary 由成员路由或当前会话提供。解析目标祖先和规则文件时均核对真实路径。 */
export async function inspectDirectoryInstructions(
  directory: string,
  boundary: string,
  signal?: AbortSignal,
): Promise<DirectoryInstruction> {
  try {
    signal?.throwIfAborted();
    if (
      !isAbsolute(directory) ||
      !isAbsolute(boundary) ||
      !contains(resolve(boundary), resolve(directory))
    )
      return { directory, status: "unavailable" };
    const memberRoot = await realpath(boundary);
    let current = resolve(directory);
    while (current !== resolve(boundary) && !(await optionalStat(current))?.isDirectory()) {
      signal?.throwIfAborted();
      current = dirname(current);
    }
    const actual = await realpath(current);
    if (!contains(memberRoot, actual)) return { directory, status: "unavailable" };
    const repo = await findInstructionProjectRoot(actual);
    const lowerBound = repo && contains(memberRoot, repo) ? repo : memberRoot;
    const directories: string[] = [];
    const layers: { path: string; text: string; revision: string; truncated: boolean }[] = [];
    let layerBytes = 0;
    for (let cursor = actual; contains(lowerBound, cursor); cursor = dirname(cursor)) {
      signal?.throwIfAborted();
      directories.push(cursor);
      const path = await inScopeFile(join(cursor, "AGENTS.md"), lowerBound);
      if (path) {
        const { bytes, truncated } = await readBounded(path);
        signal?.throwIfAborted();
        const text = new TextDecoder().decode(bytes, { stream: truncated });
        layers.push({
          path: join(cursor, "AGENTS.md"),
          text,
          revision: createHash("sha256").update(bytes).digest("hex"),
          truncated,
        });
        layerBytes += bytes.length;
        // 只由首行标记启用继承；普通 Markdown 链接和旧文件继续遵循最近来源。
        if (text.split(/\r?\n/u, 1)[0]?.trim() !== DIRECTORY_RULE_INHERIT_MARKER) break;
        if (layerBytes >= MAX_DIRECTORY_INSTRUCTION_BYTES || layers.length >= 32) {
          layers[layers.length - 1]!.truncated = true;
          break;
        }
      }
      if (cursor === lowerBound || cursor === dirname(cursor)) break;
    }
    if (layers.length) {
      const nearest = layers[0]!.path;
      const ordered = layers.reverse();
      const encoded = Buffer.from(ordered.map((layer) => layer.text).join("\n\n"));
      const limited =
        encoded.length > MAX_DIRECTORY_INSTRUCTION_BYTES ||
        ordered.some((layer) => layer.truncated);
      const sources = ordered.map(({ path, revision, truncated }) => ({
        path,
        revision,
        truncated,
      }));
      const revision =
        sources.length === 1
          ? sources[0]!.revision
          : createHash("sha256").update(JSON.stringify(sources)).digest("hex");
      return {
        directory,
        path: nearest,
        ...(sources.length > 1 ? { sources } : {}),
        status: limited ? "limited" : "loaded",
        revision,
        content: new TextDecoder().decode(encoded.subarray(0, MAX_DIRECTORY_INSTRUCTION_BYTES), {
          stream: limited,
        }),
      };
    }
    for (const candidate of directories) {
      signal?.throwIfAborted();
      const facts = await detectInstructionProjectFacts(candidate);
      signal?.throwIfAborted();
      if (facts) {
        const revision = createHash("sha256").update(JSON.stringify(facts)).digest("hex");
        return { directory, status: "facts", facts, revision };
      }
    }
    return { directory, status: "missing" };
  } catch {
    signal?.throwIfAborted();
    return { directory, status: "unavailable" };
  }
}
