import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import type { SkillSummary, SkillWatchTarget } from "@lcode/shared";

const MAX_ANCESTOR_FALLBACK_STEPS = 2;
const MAX_NON_RECURSIVE_SKILL_DIR_WATCHERS = 64;

async function isExistingDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function resolveNearestExistingAncestor(
  targetDir: string,
  maxSteps = MAX_ANCESTOR_FALLBACK_STEPS,
): Promise<string | null> {
  let current = targetDir;
  for (let step = 0; step < maxSteps; step += 1) {
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    if (await isExistingDirectory(parent)) {
      return parent;
    }
    current = parent;
  }
  return null;
}

/**
 * 为设置页与对话目录热更新生成稳定的文件监听目标：
 * - 技能根已存在：Windows/macOS 递归监听整个技能根；Linux 非递归监听技能根及已发现的本地技能子目录。
 * - 技能根尚未创建（例如首次创建 `.lcode/skills/<name>/SKILL.md` 前）：非递归监听最近已存在的父目录，
 *   待目录落盘触发刷新后自动升级到技能根监听，避免递归监听整个工作区带来的噪音。
 */
export async function resolveSkillWatchTargets(params: {
  skillRootPaths: readonly string[];
  configFilePaths?: readonly string[];
  discoveredSkills: readonly SkillSummary[];
  platform?: NodeJS.Platform;
}): Promise<SkillWatchTarget[]> {
  const runtimePlatform = params.platform ?? process.platform;
  const supportsRecursiveWatch = runtimePlatform === "win32" || runtimePlatform === "darwin";
  const byKey = new Map<string, SkillWatchTarget>();

  const upsert = (rawPath: string, recursive: boolean) => {
    const trimmed = rawPath.trim();
    if (!trimmed) return;
    const key =
      runtimePlatform === "win32"
        ? trimmed.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()
        : trimmed.replace(/\/+$/, "");
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { path: trimmed, recursive });
      return;
    }
    if (recursive && !existing.recursive) {
      byKey.set(key, { path: existing.path, recursive: true });
    }
  };

  for (const rootPath of params.skillRootPaths) {
    if (await isExistingDirectory(rootPath)) {
      upsert(rootPath, supportsRecursiveWatch);
    } else {
      const fallbackParent = await resolveNearestExistingAncestor(rootPath);
      if (fallbackParent) {
        upsert(fallbackParent, false);
      }
    }
  }

  if (!supportsRecursiveWatch) {
    let addedSkillDirs = 0;
    for (const skill of params.discoveredSkills) {
      if (skill.scope === "plugin") continue;
      if (addedSkillDirs >= MAX_NON_RECURSIVE_SKILL_DIR_WATCHERS) break;
      const skillDir = dirname(skill.sourcePath ?? skill.path);
      if (await isExistingDirectory(skillDir)) {
        upsert(skillDir, false);
        addedSkillDirs += 1;
      }
    }
  }

  for (const configFilePath of params.configFilePaths ?? []) {
    const configDir = dirname(configFilePath);
    const watchDir = (await isExistingDirectory(configDir))
      ? configDir
      : await resolveNearestExistingAncestor(configDir);
    if (watchDir) upsert(watchDir, false);
  }

  return [...byKey.values()].sort((left, right) => left.path.localeCompare(right.path));
}
