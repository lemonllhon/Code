import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, realpath, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { buildSkillMarkdown, type SkillCategoryAction } from "@lcode/shared";
import {
  getUserAgentsSkillRoot,
  getUserLcodeSkillRoot,
  getWorkspaceAgentsSkillRoot,
  getWorkspaceLcodeSkillRoot,
} from "./skillRoots.js";
import { SKILL_FILE_NAME } from "./skillDiscoveryWalk.js";

type CreateAction = Extract<SkillCategoryAction, { type: "createSkill" }>;

async function resolvePotentialRoot(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    // 第一次新建时 .lcode/skills 尚不存在，只有已有父目录的真实路径能识别工作区别名。
    return join(await resolvePotentialRoot(parent), basename(path));
  }
}

async function resolveCreationRoot(scope: CreateAction["scope"], workspace: string) {
  const personal = getUserLcodeSkillRoot();
  const project = getWorkspaceLcodeSkillRoot(workspace);
  const target = scope === "user" ? personal : project;
  const [resolved, other, compat] = await Promise.all([
    resolvePotentialRoot(target),
    resolvePotentialRoot(scope === "user" ? project : personal),
    resolvePotentialRoot(
      scope === "user" ? getWorkspaceAgentsSkillRoot(workspace) : getUserAgentsSkillRoot(),
    ),
  ]);
  // 打开资料根自身时，同一路径的技能会同时在当前项目和其他项目生效。
  // 保留现有技能的工作区优先展示，禁止把新技能写到无法隔离的两个作用域。
  if (relative(resolved, other) === "" || relative(resolved, compat) === "") {
    throw new Error("skillCategories.sharedRoot");
  }
  return target;
}

async function ensureDirectory(path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // 工作区里的 .lcode 或 skills 可能是指向别处的 junction，不能沿链接在外部落盘。
  if (!(await lstat(path)).isDirectory()) throw new Error("skillCategories.invalidRoot");
}

export async function createSkillFile(action: CreateAction, workspacePath: string) {
  const content = buildSkillMarkdown(action);
  const root = await resolveCreationRoot(action.scope, workspacePath);
  await ensureDirectory(dirname(root));
  await ensureDirectory(root);
  const dir = join(await realpath(root), action.name);
  try {
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("skillCategories.exists");
    throw error;
  }
  const path = join(dir, SKILL_FILE_NAME);
  const staging = join(dir, `.${randomUUID()}.tmp`);
  let temp;
  try {
    temp = await open(staging, "wx", 0o600);
    try {
      await temp.writeFile(content);
    } finally {
      await temp.close();
    }
    // 先写完再排他发布，避免其他窗口热更新读到半截头部。link 不覆盖并发创建的目标。
    await link(staging, path);
  } catch (error) {
    if (temp) await unlink(staging).catch(() => {});
    await rmdir(dir).catch(() => {});
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("skillCategories.exists");
    throw error;
  }
  await unlink(staging).catch(() => {});
  return {
    path,
    async rollback() {
      // 偏好提交失败时不删除用户已经修改的内容，也不递归清理别人添加的附件。
      if ((await readFile(path, "utf8")) === content) await unlink(path);
      await rmdir(dir).catch(() => {});
    },
  };
}
