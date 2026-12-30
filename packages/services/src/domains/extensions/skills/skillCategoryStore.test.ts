import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { SkillCategoryAction } from "@lcode/shared";
import { createSkillsService } from "./skillsService.js";
import { updateSkillCategories } from "./skillCategoryStore.js";

const createAction = {
  type: "createSkill",
  name: "check-copy",
  description: '示例: #1 "Hello" \\ 你好',
  body: "先检查，再总结。",
  scope: "workspace",
  mode: "manual",
  categoryId: null,
} as const;

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-skill-categories-")));
  const data = join(root, "data");
  const workspacePath = join(root, "project");
  const workspace = { workspacePath, workspaceIdentity: "  host-a  " };
  const settings = join(data, ".lcode", "cli");
  const preferences = join(settings, "skill-categories.json");
  const home = join(root, "home");
  const env = { HOME: home, USERPROFILE: home, LCODE_DATA_BASE_DIR: data };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(workspacePath);
  Object.assign(process.env, env);
  const service = createSkillsService({ isDesktopRuntime: true });
  function update(expectedRevision: number, action: SkillCategoryAction) {
    return service.updateCategories!({ ...workspace, expectedRevision, action });
  }
  return { data, settings, preferences, workspace, workspacePath, service, update };
}

test("new on-demand skills preserve their creation mode and category while overrides leave the file untouched", async (t) => {
  const { workspace, service, update } = await fixture(t);
  const { skillId, categoryId } = await update(0, {
    ...createAction,
    mode: "on-demand",
    newCategoryName: "Personal recipes",
  });
  const query = async () => (await service.list(workspace)).skills.find((s) => s.id === skillId)!;
  const skill = await query();
  assert.equal(skill.mode, "on-demand");
  assert.equal(skill.enabled, true);
  assert.equal(skill.categoryId, categoryId);
  const original = await readFile(skill.path, "utf8");
  assert.match(original, /^lcode-usage-mode: on-demand$/mu);
  for (const mode of ["manual", "disabled", "auto", "on-demand"] as const) {
    await service.setMode({ ...workspace, skillId: skill.id, mode });
    const next = await query();
    assert.equal(next.mode, mode);
    assert.equal(next.enabled, mode !== "disabled");
    assert.equal(next.categoryId, categoryId);
  }
  assert.equal(await readFile(skill.path, "utf8"), original);
});

test("category mutations check revision across service instances and protect reserved names", async (t) => {
  const { workspace, settings, preferences, service, update } = await fixture(t);
  assert.deepEqual((await service.list(workspace)).categories, { revision: 0, custom: [] });
  await assert.rejects(stat(preferences), { code: "ENOENT" });
  const other = createSkillsService();
  const action = { type: "create", name: "  Core  " } as const;
  const results = await Promise.allSettled([
    update(0, action),
    other.updateCategories!({ ...workspace, expectedRevision: 0, action }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const stale = results.find((r) => r.status === "rejected");
  assert.equal(stale?.reason.message, "skillCategories.stale");
  const { categories, watchPaths } = await other.list(workspace);
  assert.ok(watchPaths?.some((target) => target.path === settings));
  const id = categories!.custom[0]!.id;
  assert.match(id, /^custom:[a-f0-9-]+$/u);
  assert.deepEqual(categories, { revision: 1, custom: [{ id, name: "Core" }] });
  for (const name of ["开发与调试", "All", "  core ", "ＣＯＲＥ"]) {
    await assert.rejects(update(1, { type: "create", name }), /skillCategories\.duplicate/u);
  }
  await assert.rejects(update(1, { type: "delete", id: "development" }));
  await update(1, { type: "rename", id, name: "核心" });
  assert.deepEqual((await other.list(workspace)).categories, {
    revision: 2,
    custom: [{ id, name: "核心" }],
  });
});

test("created skills round-trip through discovery, respect scope and workspace identity, and survive category deletion", async (t) => {
  const { workspace, service, preferences, update } = await fixture(t);
  const first = await update(0, { ...createAction, newCategoryName: "专项" });
  const id = first.categoryId!;
  const personal = await update(1, {
    ...createAction,
    scope: "user",
    mode: "auto",
    categoryId: "documents",
  });
  const other = createSkillsService({ isDesktopRuntime: true });
  const { skills } = await other.list({ ...workspace, workspaceIdentity: "host-a" });
  const local = skills.find((skill) => skill.scope === "workspace")!;
  const user = skills.find((skill) => skill.scope === "user")!;
  assert.equal(local.id, first.skillId);
  assert.equal(local.description, createAction.description);
  assert.equal(local.body, createAction.body);
  assert.equal(local.mode, "manual");
  assert.equal(local.categoryId, id);
  assert.equal(user.id, personal.skillId);
  assert.equal(user.mode, "auto");
  assert.equal(user.categoryId, "documents");
  const aliased = (await service.list({ ...workspace, workspaceIdentity: "host-b" })).skills;
  assert.equal(aliased.find((skill) => skill.scope === "workspace")?.categoryId, undefined);
  assert.equal(aliased.find((skill) => skill.scope === "user")?.categoryId, "documents");
  const original = await readFile(local.path, "utf8");
  await update(2, { type: "delete", id });
  assert.equal(
    (await service.list(workspace)).skills.find((s) => s.id === local.id)?.categoryId,
    undefined,
  );
  await assert.rejects(update(3, { type: "assign", skillId: local.id, categoryId: id }));
  await assert.rejects(update(3, { type: "assign", skillId: "unknown", categoryId: "media" }));
  await update(3, { type: "assign", skillId: local.id, categoryId: "uncategorized" });
  assert.equal(
    (await service.list(workspace)).skills.find((s) => s.id === local.id)?.categoryId,
    "uncategorized",
  );
  await update(4, { type: "assign", skillId: local.id, categoryId: null });
  assert.equal(
    (await service.list(workspace)).skills.find((s) => s.id === local.id)?.categoryId,
    undefined,
  );
  assert.equal(await readFile(local.path, "utf8"), original);
  const saved = await readFile(preferences, "utf8");
  assert.ok(!saved.includes(createAction.name) && !saved.includes("host-a"));
  await service.deleteSkill({ ...workspace, skillId: user.id });
  assert.deepEqual(JSON.parse(await readFile(preferences, "utf8")).assignments, {});
});

test("plugin category follows its plugin across versions and leaves plugin files untouched", async (t) => {
  const { workspace, settings, service, update } = await fixture(t);
  const root = join(
    settings,
    "plugins",
    "cache",
    "lcode-plugins-official",
    "skill-creator",
    "0.1.0",
  );
  await mkdir(join(root, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(root, ".lcode-plugin", "plugin.json"),
    JSON.stringify({ name: "skill-creator" }),
  );
  const entry = join("skills", "skill-creator", "SKILL.md");
  const content = "---\nname: skill-creator\ndescription: Build skills\n---\nBody\n";
  await mkdir(dirname(join(root, entry)), { recursive: true });
  await writeFile(join(root, entry), content);
  const plugin = (await service.list(workspace)).skills.find((skill) => skill.scope === "plugin")!;
  await update(0, { type: "assign", skillId: plugin.id, categoryId: "planning" });
  const nextVersion = join(dirname(root), "0.2.0");
  await rename(root, nextVersion);
  const after = (await service.list(workspace)).skills.find((skill) => skill.scope === "plugin")!;
  assert.notEqual(after.id, plugin.id);
  assert.equal(after.categoryId, "planning");
  assert.equal(await readFile(join(nextVersion, entry), "utf8"), content);
});

test("creation rejects unsupported scope, invalid names and content, and never overwrites an occupied directory", async (t) => {
  const { workspace, workspacePath, service, preferences, update } = await fixture(t);
  const web = createSkillsService({ isDesktopRuntime: false });
  await assert.rejects(
    web.updateCategories!({
      ...workspace,
      expectedRevision: 0,
      action: { ...createAction, scope: "user" },
    }),
  );
  for (const name of ["../outside", "con", "build", "Bad-Name"]) {
    await assert.rejects(update(0, { ...createAction, name }));
  }
  await assert.rejects(update(0, { ...createAction, description: "text\nname: other" }));
  await assert.rejects(update(0, { ...createAction, body: "文".repeat(40000) }));
  const target = join(workspacePath, ".lcode", "skills", createAction.name);
  await mkdir(target, { recursive: true });
  await writeFile(join(target, "keep.md"), "preserve");
  await assert.rejects(
    update(0, { ...createAction, newCategoryName: "不应保存" }),
    /skillCategories\.exists/u,
  );
  assert.equal(await readFile(join(target, "keep.md"), "utf8"), "preserve");
  assert.deepEqual((await service.list(workspace)).categories, { revision: 0, custom: [] });
  await assert.rejects(stat(preferences), { code: "ENOENT" });
});

test("reject conflicting mode overrides and roll back an uncommitted skill without removing external edits", async (t) => {
  const { workspacePath, workspace, settings, preferences, update } = await fixture(t);
  const target = join(workspacePath, ".lcode", "skills", createAction.name);
  const path = join(target, "SKILL.md");
  const configPath = join(settings, "config.json");
  await mkdir(settings, { recursive: true });
  const config = JSON.stringify({ skills: { [path]: { mode: "auto" } } });
  await writeFile(configPath, config);
  const action = { ...createAction, newCategoryName: "归属" };
  await assert.rejects(update(0, action), /skillCategories\.modeConflict/u);
  await assert.rejects(stat(target), { code: "ENOENT" });
  assert.equal(await readFile(configPath, "utf8"), config);
  await assert.rejects(stat(preferences), { code: "ENOENT" });

  await assert.rejects(
    updateSkillCategories(
      { ...workspace, action, expectedRevision: 0 },
      { userScopeAvailable: true },
      async () => {
        await writeFile(path, "external edit");
        throw new Error("discovery failed");
      },
    ),
    /discovery failed/u,
  );
  assert.equal(await readFile(path, "utf8"), "external edit");
  await assert.rejects(stat(preferences), { code: "ENOENT" });
});

test("opening the active data root or its alias preserves visibility but cannot create in either scope", async (t) => {
  const { data, workspacePath, preferences, service } = await fixture(t);
  const alias = join(workspacePath, "profile");
  const skillRoot = join(data, ".lcode", "skills");
  await mkdir(join(skillRoot, "existing"), { recursive: true });
  await writeFile(join(skillRoot, "existing", "SKILL.md"), "body");
  await symlink(data, alias, process.platform === "win32" ? "junction" : "dir");
  for (const path of [data, alias]) {
    const { skills } = await service.list({ workspacePath: path });
    assert.deepEqual(
      skills.filter((item) => item.name === "existing").map((item) => item.scope),
      ["workspace"],
    );
    for (const scope of ["workspace", "user"] as const) {
      await assert.rejects(
        service.updateCategories!({
          workspacePath: path,
          expectedRevision: 0,
          action: { ...createAction, scope, newCategoryName: "拒绝重合" },
        }),
        /skillCategories\.sharedRoot/u,
      );
    }
  }
  await assert.rejects(stat(preferences), { code: "ENOENT" });
  await assert.rejects(stat(join(skillRoot, createAction.name)), { code: "ENOENT" });
});

test("a regular workspace alias stays writable before personal skill directories exist", async (t) => {
  const { data, workspacePath, service } = await fixture(t);
  const alias = join(dirname(workspacePath), "alias");
  await symlink(workspacePath, alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(stat(data), { code: "ENOENT" });
  const created = await service.updateCategories!({
    workspacePath: alias,
    expectedRevision: 0,
    action: { ...createAction, categoryId: "media" },
  });
  const { skills } = await service.list({ workspacePath: alias });
  assert.equal(skills.find((item) => item.id === created.skillId)?.categoryId, "media");
});

test("creating cannot escape through a workspace junction and broken preferences cannot hide skills or be overwritten", async (t) => {
  const { workspace, workspacePath, data, preferences, service, update } = await fixture(t);
  await mkdir(data);
  await symlink(
    data,
    join(workspacePath, ".lcode"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(update(0, createAction));
  await assert.rejects(stat(join(data, "skills")), { code: "ENOENT" });
  await update(0, { ...createAction, scope: "user" });
  for (const broken of [
    "{broken",
    '{"revision":1,"custom":[],"assignments":{"unknown":"media"}}',
  ]) {
    await writeFile(preferences, broken);
    const result = await service.list(workspace);
    assert.equal(result.categories, undefined);
    assert.ok(result.skills.some((skill) => skill.name === createAction.name));
    await assert.rejects(update(1, { type: "create", name: "保留" }));
    assert.equal(await readFile(preferences, "utf8"), broken);
  }
});
