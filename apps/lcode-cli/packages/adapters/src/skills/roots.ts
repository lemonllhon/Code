import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { SkillRoot, SkillSource } from "@lcode/contracts";
import { dataBaseStoragePaths } from "../config/data-base-paths.js";

const GIT_MARKER = ".git";
const HOME_PREFIX = "~/";
const PRIORITY_STEP = 10;
const SKILLS_DIR = "skills";
const LCODE_DIR = ".lcode";
const AGENTS_DIR = ".agents";

export interface SkillRootResolutionOptions {
  homeDirectory?: string;
  env?: NodeJS.ProcessEnv;
  extraRoots?: string[];
  extraResolvedRoots?: SkillRoot[];
  includeLcodeSkills?: boolean;
}

export function resolveSkillHome(options: SkillRootResolutionOptions) {
  const env = options.env ?? process.env;
  const paths = dataBaseStoragePaths(env);
  return (
    options.homeDirectory ??
    (paths ? dirname(paths.root) : env.HOME?.trim() || env.USERPROFILE?.trim() || homedir())
  );
}

export async function resolveDefaultSkillRoots(
  workingDirectory: string,
  options: SkillRootResolutionOptions = {},
): Promise<SkillRoot[]> {
  const resolvedWorkingDirectory = resolve(workingDirectory);
  const roots: SkillRoot[] = [];
  const includeLcode = options.includeLcodeSkills ?? true;
  let priority = 0;
  const nextPriority = () => {
    priority += PRIORITY_STEP;
    return priority;
  };

  for (const extraRoot of options.extraRoots ?? []) {
    roots.push(
      root(
        resolveConfiguredRoot(extraRoot, resolvedWorkingDirectory),
        "project",
        "zcode",
        nextPriority(),
      ),
    );
  }

  if (includeLcode) {
    // 设置页和同步都从活动资料根读取两组个人技能。固定使用 homedir() 会漏掉新技能，
    // 也会把旧资料区的技能自动带进新会话。显式 homeDirectory 仍优先。
    const home = resolveSkillHome(options);
    roots.push(...skillRootsForBase(home, "user", nextPriority));
  }

  const projectDirectories = await resolveProjectSkillDirectories(resolvedWorkingDirectory);
  for (const directory of projectDirectories) {
    if (includeLcode) {
      roots.push(...skillRootsForBase(directory, "project", nextPriority));
    }
  }

  // Host 在个人根与项目根重合时保留项目作用域。按真实路径过滤重复的个人根，
  // 既覆盖目录链接，又保留独立根的原有优先级和项目路径，供分类归属使用。
  const paths = await Promise.all(roots.map(({ path }) => realpath(path).catch(() => path)));
  const projectRoots = new Set(paths.filter((_, index) => roots[index]?.scope === "project"));
  const unique = roots.filter(
    (entry, index) => entry.scope !== "user" || !projectRoots.has(paths[index] ?? entry.path),
  );
  return [...unique, ...(options.extraResolvedRoots ?? [])];
}

async function resolveProjectSkillDirectories(workingDirectory: string): Promise<string[]> {
  const worktreeRoot = await findWorktreeRoot(workingDirectory);
  if (!worktreeRoot) return [workingDirectory];

  const directories: string[] = [];
  let current = workingDirectory;
  while (true) {
    directories.push(current);
    if (current === worktreeRoot || current === dirname(current)) break;
    current = dirname(current);
  }
  return directories;
}

async function findWorktreeRoot(workingDirectory: string): Promise<string | null> {
  let current = workingDirectory;
  while (true) {
    if (await pathExists(join(current, GIT_MARKER))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function skillRootsForBase(
  baseDirectory: string,
  scope: SkillRoot["scope"],
  nextPriority: () => number,
): SkillRoot[] {
  // 合并而不是 fallback：用户可能同时安装原生 `.lcode` skill 和兼容 `.agents` skill。
  // 同一级别仍保持 `.lcode` 优先，后续同名按 root 顺序解析。
  return [
    root(join(baseDirectory, LCODE_DIR, SKILLS_DIR), scope, "zcode", nextPriority()),
    root(join(baseDirectory, AGENTS_DIR, SKILLS_DIR), scope, "agents", nextPriority()),
  ];
}

function root(
  path: string,
  scope: SkillRoot["scope"],
  source: SkillSource,
  priority: number,
): SkillRoot {
  return {
    path: resolve(path),
    scope,
    source,
    priority,
  };
}

function resolveConfiguredRoot(path: string, workingDirectory: string): string {
  const expanded = path.startsWith(HOME_PREFIX)
    ? join(homedir(), path.slice(HOME_PREFIX.length))
    : path;
  return isAbsolute(expanded) ? expanded : resolve(workingDirectory, expanded);
}
