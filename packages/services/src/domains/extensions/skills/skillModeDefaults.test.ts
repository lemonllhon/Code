import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import * as host from "./skillsService.js";

const key = (path: string) => path.replaceAll("\\", "/");

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-reset-modes-")));
  const data = join(root, "data");
  const workspacePath = join(root, "workspace");
  const workspace = { workspacePath, workspaceIdentity: " host-A " };
  const cli = join(data, ".lcode", "cli");
  const config = join(cli, "config.json");
  const project = join(workspacePath, ".lcode", "config.json");
  const previous = process.env.LCODE_DATA_BASE_DIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  process.env.LCODE_DATA_BASE_DIR = data;
  const officialRoot = join(
    cli,
    "plugins",
    "cache",
    "lcode-plugins-official",
    "skill-creator",
    "0.1.0",
  );
  await mkdir(join(officialRoot, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(officialRoot, ".lcode-plugin", "plugin.json"),
    JSON.stringify({ name: "skill-creator" }),
  );
  const manifest = async (base: string, name: string, header = "") => {
    const file = join(base, "skills", name, "SKILL.md");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      "---\nname: " + name + "\ndescription: Test\n" + header + "---\n\nTest\n",
    );
    return file;
  };
  const user = await manifest(
    join(data, ".lcode"),
    "skill-creator",
    "disable-model-invocation: true\n",
  );
  const other = await manifest(join(data, ".lcode"), "sample");
  const official = await manifest(officialRoot, "skill-creator", "lcode-usage-mode: on-demand\n");
  const local = await manifest(join(workspacePath, ".lcode"), "skill-creator");
  const legacy = {
    skill: { [user]: { enable: true } },
    skills: {
      metadataBudget: 712,
      [key(other)]: { mode: "manual", extra: true },
      [key(official)]: { mode: "disabled" },
      [key(local)]: { mode: "on-demand" },
    },
    extra: { saved: 3 },
  };
  const save = (value: unknown) => writeFile(config, JSON.stringify(value));
  await save(legacy);
  const service = host.createSkillsService({ isDesktopRuntime: true });
  const list = async () => (await service.list(workspace)).skills;
  const items = await list();
  function entry(path: string, rows = items) {
    const item = rows.find((x) => x.path === path);
    if (!item?.mode) throw Error("Missing fixture");
    return { skillId: item.id, mode: item.mode };
  }
  const raw = () => readFile(config, "utf8");
  const read = async () => JSON.parse(await raw());
  const personal = {
    ...workspace,
    scope: "user" as const,
    skills: [entry(user), entry(other), entry(official)],
  };
  return {
    workspace,
    service,
    list,
    user,
    other,
    local,
    official,
    entry,
    save,
    raw,
    read,
    config,
    project,
    legacy,
    personal,
    manifest,
    officialRoot,
  };
}

test("resetting personal and plugin modes preserves same-named workspace settings, unrelated fields and file defaults", async (t) => {
  const f = await fixture(t);
  const beforeFile = await readFile(f.user, "utf8");
  assert.deepEqual(await f.service.resetModes(f.personal), { changed: 3 });
  const items = await f.list();
  assert.deepEqual(
    [f.user, f.other, f.official, f.local].map((path) => f.entry(path, items).mode),
    ["manual", "auto", "on-demand", "on-demand"],
  );
  assert.deepEqual(await f.read(), {
    skills: {
      metadataBudget: 712,
      [key(f.local)]: { mode: "on-demand" },
      [key(f.other)]: { extra: true },
    },
    extra: { saved: 3 },
  });
  const expected = await f.raw();
  const refreshed = {
    ...f.personal,
    skills: [f.user, f.other, f.official].map((path) => f.entry(path, items)),
  };
  assert.deepEqual(await f.service.resetModes(refreshed), { changed: 0 });
  assert.equal(await f.raw(), expected);
  await f.service.resetModes({ ...f.workspace, scope: "workspace", skills: [f.entry(f.local)] });
  assert.equal(f.entry(f.local, await f.list()).mode, "auto");
  assert.equal(await readFile(f.user, "utf8"), beforeFile);
});

test("unchanged resets keep empty sections, aliases and corrupt path records are handled without data loss", async (t) => {
  const f = await fixture(t);
  await f.save({ skill: {}, skills: {} });
  const clean = await f.raw();
  const user = f.entry(f.user, await f.list());
  const request = { ...f.personal, skills: [user] };
  assert.deepEqual(await f.service.resetModes(request), { changed: 0 });
  assert.equal(await f.raw(), clean);
  for (const invalid of [{ mode: "unknown" }, { enable: "true" }, { defaultMode: "unknown" }]) {
    await f.save({ skills: { [key(f.user)]: invalid } });
    const before = await f.raw();
    await assert.rejects(f.service.resetModes(request), /invalidConfig/);
    assert.equal(await f.raw(), before);
  }
  const alias = f.user.replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
  await f.save({
    skill: { [alias]: { enable: false } },
    skills: { [key(f.user)]: { mode: "manual" } },
  });
  assert.deepEqual(await f.service.resetModes(request), { changed: 0 });
  assert.deepEqual(await f.read(), {});
});

test("an empty project record cannot make a reviewed change report success while the file default remains active", async (t) => {
  const f = await fixture(t);
  await f.save({});
  await writeFile(f.project, JSON.stringify({ skills: { [key(f.local)]: {} } }));
  const local = f.entry(f.local, await f.list());
  await assert.rejects(
    host.applyReviewedSkillModes({ ...f.workspace, skills: [{ ...local, defaultMode: "manual" }] }),
    /projectOverride/,
  );
  assert.deepEqual(await f.read(), {});
});

test("removing a reviewed skill clears the baseline before a different skill can reuse its path", async (t) => {
  const f = await fixture(t);
  await host.applyReviewedSkillModes({
    ...f.workspace,
    skills: [{ ...f.entry(f.local), defaultMode: "on-demand" }],
  });
  assert.equal((await f.read()).skills[key(f.local)].defaultMode, "on-demand");
  await f.service.deleteSkill({ ...f.workspace, skillId: f.entry(f.local).skillId });
  assert.equal((await f.read()).skills[key(f.local)], undefined);
  await f.manifest(join(f.workspace.workspacePath, ".lcode"), "skill-creator");
  assert.equal(f.entry(f.local, await f.list()).mode, "auto");
});

test("reviewed modes survive a later explicit change and reset, while official plugins follow the current file", async (t) => {
  const f = await fixture(t);
  const apply = () =>
    host.applyReviewedSkillModes({
      ...f.workspace,
      skills: [
        { ...f.entry(f.other), defaultMode: "disabled" },
        { ...f.entry(f.official), defaultMode: "on-demand" },
        { ...f.entry(f.user), defaultMode: "manual" },
        { ...f.entry(f.local), defaultMode: "on-demand" },
      ],
    });
  assert.equal("applyReviewedSkillModes" in f.service, false);
  assert.deepEqual(await apply(), { changed: 3 });
  const checked = await f.read();
  assert.equal(checked.skills[key(f.user)], undefined);
  assert.equal(checked.skills[key(f.official)], undefined);
  assert.deepEqual(checked.skills[key(f.local)], { mode: "on-demand", defaultMode: "on-demand" });
  assert.deepEqual(checked.skills[key(f.other)], {
    mode: "disabled",
    defaultMode: "disabled",
    extra: true,
  });
  const fresh = host.createSkillsService({ isDesktopRuntime: true });
  for (const path of [f.official, f.other, f.local])
    await fresh.setMode({ ...f.workspace, skillId: f.entry(path).skillId, mode: "auto" });
  await f.manifest(f.officialRoot, "skill-creator", "disable-model-invocation: true\n");
  const rows = await f.list();
  for (const [scope, paths] of [
    ["workspace", [f.local]],
    ["user", [f.other, f.official]],
  ] as const) {
    const skills = paths.map((path) => f.entry(path, rows));
    assert.deepEqual(await fresh.resetModes({ ...f.workspace, scope, skills }), {
      changed: skills.length,
    });
  }
  const result = await f.list();
  assert.equal(f.entry(f.official, result).mode, "manual");
  assert.equal(f.entry(f.other, result).mode, "disabled");
  assert.equal(f.entry(f.local, result).mode, "on-demand");
  assert.equal((await f.read()).skills[key(f.official)], undefined);
});

test("malformed, out-of-scope and stale batches reject before replacing any item", async (t) => {
  const f = await fixture(t);
  const before = await f.raw();
  const entry = f.entry(f.user);
  for (const extra of [
    f.entry(f.local),
    entry,
    { ...entry, skillId: "missing" },
    { ...f.entry(f.other), mode: "auto" as const },
    { ...f.entry(f.other), defaultMode: "auto" },
  ]) {
    await assert.rejects(f.service.resetModes({ ...f.personal, skills: [entry, extra] }));
    assert.equal(await f.raw(), before);
  }
  await assert.rejects(
    host.applyReviewedSkillModes({
      ...f.workspace,
      skills: [{ ...f.entry(f.official), defaultMode: "auto" }],
    }),
  );
  await assert.rejects(
    host.createSkillsService({ isDesktopRuntime: false }).resetModes(f.personal),
  );
  assert.equal(await f.raw(), before);
  await writeFile(f.config, "{malformed");
  await assert.rejects(f.service.resetModes(f.personal));
  assert.equal(await f.raw(), "{malformed");
});

test("project priority rejects masked defaults and user scope cannot reset a project-only plugin", async (t) => {
  const f = await fixture(t);
  const projectPlugin = join(f.workspace.workspacePath, "tools");
  await mkdir(join(projectPlugin, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(projectPlugin, ".lcode-plugin", "plugin.json"),
    JSON.stringify({ name: "local-helpers" }),
  );
  const skill = await f.manifest(projectPlugin, "helper");
  const project = JSON.stringify({
    plugins: { dirs: [projectPlugin] },
    skills: { [key(f.user)]: { mode: "disabled" } },
  });
  await writeFile(f.project, project);
  const rows = await f.list();
  const user = f.entry(f.user, rows);
  assert.equal(user.mode, "disabled");
  const before = await f.raw();
  await assert.rejects(
    f.service.resetModes({ ...f.personal, skills: [f.entry(f.other), user] }),
    /projectOverride/,
  );
  await assert.rejects(f.service.resetModes({ ...f.personal, skills: [f.entry(skill, rows)] }));
  assert.equal(await f.raw(), before);
  assert.equal(await readFile(f.project, "utf8"), project);
  await writeFile(f.project, JSON.stringify({ skills: { [key(f.user)]: { mode: "broken" } } }));
  await assert.rejects(f.service.resetModes(f.personal), /invalidConfig/);
  assert.equal(await f.raw(), before);
});

test("queued and competing writes preserve current values across resets", async (t) => {
  const f = await fixture(t);
  const first = f.service.setMode({
    ...f.workspace,
    skillId: f.entry(f.user).skillId,
    mode: "disabled",
  });
  const stale = f.service.resetModes(f.personal);
  await Promise.all([first, assert.rejects(stale, /stale/)]);
  const other = host.createSkillsService({ isDesktopRuntime: true });
  const result = await Promise.allSettled(
    [other, f.service].map((service) =>
      service.resetModes({ ...f.personal, skills: [f.entry(f.other)] }),
    ),
  );
  assert.equal(result.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(result.filter((r) => r.status === "rejected").length, 1);
  const rows = await f.list();
  assert.equal(f.entry(f.user, rows).mode, "disabled");
  assert.equal(f.entry(f.other, rows).mode, "auto");
  assert.equal(f.entry(f.local, rows).mode, "on-demand");
});
