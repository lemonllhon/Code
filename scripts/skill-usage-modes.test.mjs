import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { parseConfigFileToRuntimePatchWithDiagnostics } from "../apps/lcode-cli/packages/adapters/src/config/schema.ts";
import {
  collectDisabledPaths,
  collectManualPaths,
  collectOnDemandPaths,
} from "../apps/lcode-cli/packages/bootstrap/src/skill-command-overrides.ts";
import { buildSkillsSection } from "../apps/lcode-cli/packages/core/src/context/sections/skills.ts";
import { createNodeSkillAdapter } from "../apps/lcode-cli/packages/adapters/src/skills/index.ts";
import { skillToolEntry } from "../apps/lcode-cli/packages/core/src/tool/handlers/skill.ts";
import { getSkillReferenceCatalog } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/skill-reference-catalog.ts";
import { lcodeSkillsReferenceCatalogResultSchema } from "../packages/shared/src/index.ts";

test("manual skills stay loadable while all default prompt projections exclude their metadata", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-skill-modes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "skills");
  const paths = {};
  for (const name of [
    "auto-sample",
    "manual-secret",
    "on-demand-secret",
    "disabled-sample",
    "legacy-disabled",
  ]) {
    await mkdir(join(root, name), { recursive: true });
    paths[name] = join(root, name, "SKILL.md");
    await writeFile(
      paths[name],
      `---\nname: ${name}\ndescription: ${name} description\n---\n${name} body`,
    );
  }
  const { config } = parseConfigFileToRuntimePatchWithDiagnostics({
    skill: { [paths["auto-sample"]]: { mode: "auto" } },
    skills: {
      enabled: true,
      [paths["manual-secret"]]: { mode: "manual" },
      [paths["on-demand-secret"]]: { mode: "on-demand" },
      [paths["disabled-sample"]]: { mode: "disabled" },
      [paths["legacy-disabled"]]: { enable: false },
    },
  });
  const adapter = createNodeSkillAdapter({
    disabledPaths: collectDisabledPaths(config.skillOverrides),
    manualPaths: collectManualPaths(config.skillOverrides),
    onDemandPaths: collectOnDemandPaths(config.skillOverrides),
  });
  const roots = [{ path: root, priority: 1, scope: "project", source: "agents" }];
  const request = { workingDirectory: directory, roots };
  const outcome = await adapter.discoverSkills(request);
  assert.deepEqual(
    outcome.skills.map((skill) => skill.name),
    ["auto-sample", "manual-secret", "on-demand-secret"],
  );
  assert.equal(outcome.skills[1]?.policy?.allowImplicitInvocation, false);
  const catalog = await getSkillReferenceCatalog(
    {
      sessions: new Map([["fixture-session", { app: { getSkillCatalog: async () => outcome } }]]),
      deps: {},
    },
    {
      workspace: { workspacePath: directory, workspaceKey: directory },
      sessionId: "fixture-session",
    },
  );
  assert.equal(lcodeSkillsReferenceCatalogResultSchema.parse(catalog).authority, "session");
  assert.deepEqual(
    catalog.skills.map(({ name, mode }) => [name, mode]),
    [
      ["auto-sample", "auto"],
      ["manual-secret", "manual"],
      ["on-demand-secret", "on-demand"],
    ],
  );
  const demand = catalog.skills.find((s) => s.mode === "on-demand");
  assert.equal(
    lcodeSkillsReferenceCatalogResultSchema.safeParse({
      ...catalog,
      skills: [{ ...demand, mode: "disabled" }],
    }).success,
    false,
  );
  assert.equal(
    buildSkillsSection({ outcome: { ...outcome, skills: outcome.skills.slice(1) } }),
    null,
  );
  assert.equal(
    (await adapter.loadSkill({ ...request, name: "on-demand-secret" })).content,
    "on-demand-secret body",
  );
  for (const metadataBudget of [20_000, 1]) {
    const content = buildSkillsSection({ outcome, metadataBudget }).content;
    assert.match(content, /auto-sample/);
    assert.doesNotMatch(content, /on-demand-secret/);
    assert.ok(!content.includes("manual-secret"));
    assert.ok(!content.includes(paths["manual-secret"]));
    assert.doesNotMatch(content, /disabled-sample|legacy-disabled/);
  }
  assert.equal(buildSkillsSection({ outcome: { ...outcome, skills: [outcome.skills[1]] } }), null);
  assert.equal(
    (await adapter.loadSkill({ ...request, name: "manual-secret" })).content,
    "manual-secret body",
  );
  const toolContext = {
    workingDirectory: directory,
    skillPort: { loadSkill: (input) => adapter.loadSkill({ ...input, roots }) },
  };
  assert.match(
    await skillToolEntry.handler({ skill: "manual-secret" }, toolContext),
    /manual-secret body/,
  );
  await assert.rejects(
    skillToolEntry.handler({ skill: "disabled-sample" }, toolContext),
    /Skill not found/,
  );
  await assert.rejects(
    adapter.loadSkill({ ...request, name: "disabled-sample" }),
    /Skill not found/,
  );
  await assert.rejects(
    adapter.loadSkill({ ...request, name: "legacy-disabled" }),
    /Skill not found/,
  );

  // Windows junction 与普通符号链接都必须沿真实路径匹配模式，不能因入口路径不同泄漏默认条目。
  const linkedRoot = join(directory, "linked-skills");
  await symlink(root, linkedRoot, process.platform === "win32" ? "junction" : "dir");
  const linked = await adapter.discoverSkills({
    ...request,
    roots: [{ ...roots[0], path: linkedRoot }],
  });
  assert.equal(
    linked.skills.find((skill) => skill.name === "on-demand-secret")?.policy?.onDemand,
    true,
  );
  assert.equal(
    linked.skills.find((skill) => skill.name === "manual-secret")?.policy?.allowImplicitInvocation,
    false,
  );
});

test("plugin declaration limits implicit discovery but keeps qualified names explicitly loadable", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-declared-mode-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "skills");
  await mkdir(join(directory, ".claude-plugin"));
  await writeFile(join(directory, ".claude-plugin", "plugin.json"), '{"name":"fixture"}');
  const declarations = {
    explicit: "disable-model-invocation: true # manual",
    demand: "lcode-usage-mode: on-demand",
    protected: "lcode-usage-mode: on-demand\ndisable-model-invocation: true",
    ordinary: "disable-model-invocation: false",
    quoted: 'disable-model-invocation: "true"',
    nested: "metadata:\n  disable-model-invocation: true",
    example: "# disable-model-invocation: true",
  };
  for (const [name, declaration] of Object.entries(declarations)) {
    await mkdir(join(root, name), { recursive: true });
    await writeFile(
      join(root, name, "SKILL.md"),
      [
        "---",
        "name: " + name,
        "description: sample",
        declaration,
        "---",
        "disable-model-invocation: true",
      ].join("\r\n"),
    );
  }
  const request = {
    workingDirectory: directory,
    roots: [{ path: root, priority: 1, scope: "project", source: "plugin" }],
  };
  const adapter = createNodeSkillAdapter();
  const outcome = await adapter.discoverSkills(request);
  assert.equal(outcome.skills.length, 7);
  const item = (await adapter.loadSkill({ ...request, name: "fixture:demand" })).metadata;
  assert.equal(item.safeToAutoLoad, true);
  assert.deepEqual(item.policy, { allowImplicitInvocation: false, onDemand: true });
  assert.deepEqual(
    (await adapter.loadSkill({ ...request, name: "fixture:protected" })).metadata.policy,
    { allowImplicitInvocation: false },
  );
  for (const metadataBudget of [20_000, 1]) {
    const content = buildSkillsSection({ outcome, metadataBudget }).content;
    assert.doesNotMatch(content, /fixture:(explicit|demand|protected)/);
    for (const name of ["ordinary", "quoted", "nested", "example"]) {
      assert.ok(content.includes("fixture:" + name));
    }
  }
  const loaded = await adapter.loadSkill({ ...request, name: "fixture:explicit" });
  assert.equal(loaded.content, "disable-model-invocation: true");
  assert.equal(loaded.metadata.policy.allowImplicitInvocation, false);
  const path = join(root, "explicit", "SKILL.md");
  const disabled = createNodeSkillAdapter({ autoPaths: [path], disabledPaths: [path] });
  await assert.rejects(
    disabled.loadSkill({ ...request, name: "fixture:explicit" }),
    /Skill not found/,
  );
});

test("only on-demand searches read current Host category assignments in the active workspace", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-demand-categories-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspacePath = join(directory, "repo");
  const env = { LCODE_DATA_BASE_DIR: directory };
  const prev = process.env.LCODE_DATA_BASE_DIR;
  t.after(() => {
    if (prev === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = prev;
  });
  process.env.LCODE_DATA_BASE_DIR = directory;
  await mkdir(workspacePath);
  const { createSkillsService } =
    await import("../packages/services/src/domains/extensions/skills/skillsService.ts");
  const service = createSkillsService({ isDesktopRuntime: true });
  const workspace = { workspacePath, workspaceIdentity: "host-a" };
  const create = {
    type: "createSkill",
    scope: "workspace",
    mode: "on-demand",
    name: "deploy",
    body: "Demo",
    description: "Fixture",
    categoryId: null,
  };
  const update = (expectedRevision, action) =>
    service.updateCategories({ ...workspace, expectedRevision, action });
  const { categoryId } = await update(0, { ...create, newCategoryName: "Private releases" });
  await update(1, { ...create, name: "chatcut-video-editor", scope: "user" });
  await update(2, { ...create, name: "auto-test", mode: "auto", categoryId });
  await update(3, { ...create, name: "manual-test", mode: "manual", categoryId });
  const adapter = createNodeSkillAdapter({ env, workspaceIdentity: "  host-a  " });
  const request = { workingDirectory: workspacePath };
  const search = { ...request, includeSearchCategories: true };
  const entry = (r, name) => r.skills.find((item) => item.name === name);
  const categories = async (source = adapter, req = search) =>
    entry(await source.discoverSkills(req), "deploy").searchCategories;
  const plain = await adapter.discoverSkills(request);
  assert.ok(plain.skills.every((skill) => !("searchCategories" in skill)));
  const result = await adapter.discoverSkills(search);
  assert.deepEqual(entry(result, "deploy").searchCategories, ["Private releases"]);
  const childDir = join(workspacePath, "src");
  await mkdir(join(workspacePath, ".git"));
  await mkdir(childDir);
  const fromChild = { ...search, workingDirectory: childDir, categoryWorkspacePath: workspacePath };
  assert.deepEqual(await categories(adapter, fromChild), ["Private releases"]);
  assert.deepEqual(await categories(createNodeSkillAdapter({ env }), fromChild), []);
  assert.deepEqual(entry(result, "chatcut-video-editor").searchCategories, [
    "设计与媒体",
    "Design & media",
  ]);
  for (const name of ["manual-test", "auto-test"])
    assert.ok(!("searchCategories" in entry(result, name)));
  await update(4, { type: "rename", id: categoryId, name: "New name" });
  assert.deepEqual(await categories(), ["New name"]);
  for (const options of [
    { workspaceIdentity: "host-b" },
    { workspaceIdentity: "host-a", skipUserConfig: true },
    { env: { LCODE_DATA_BASE_DIR: join(directory, "other") }, workspaceIdentity: "host-a" },
  ]) {
    const scoped = createNodeSkillAdapter({ env, ...options });
    assert.deepEqual(await categories(scoped), []);
  }
  const loaded = await adapter.loadSkill({ ...request, name: "deploy" });
  assert.ok(!("searchCategories" in loaded.metadata));
  await writeFile(join(directory, ".lcode", "cli", "skill-categories.json"), "{broken");
  assert.deepEqual(await categories(), []);
});

test("singular and plural skill modes validate, with plural overrides taking precedence", () => {
  const path = join(tmpdir(), "fixture-skill", "SKILL.md");
  const { config } = parseConfigFileToRuntimePatchWithDiagnostics({
    skill: { [path]: { mode: "disabled" } },
    skills: { [path.replaceAll("\\", "/")]: { mode: "manual", enable: false } },
  });
  assert.deepEqual(collectDisabledPaths(config.skillOverrides), []);
  assert.deepEqual(collectManualPaths(config.skillOverrides), [path.replaceAll("\\", "/")]);
  for (const key of ["skill", "skills"]) {
    assert.throws(() =>
      parseConfigFileToRuntimePatchWithDiagnostics({ [key]: { [path]: { mode: "sometimes" } } }),
    );
  }
});

test("SkillsService persists mode transitions, legacy aliases and concurrent writes through one owner", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-skill-settings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const serviceUrl = pathToFileURL(
    resolve("packages/services/src/domains/extensions/skills/skillsService.ts"),
  ).href;
  const bootstrapUrl = pathToFileURL(
    resolve("apps/lcode-cli/packages/bootstrap/src/skills.ts"),
  ).href;
  const source = `
    import assert from 'node:assert/strict';
    import { mkdir, writeFile, readFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { createSkillsService } from ${JSON.stringify(serviceUrl)};
    import { listLCodeSkills, inspectLCodeSkill } from ${JSON.stringify(bootstrapUrl)};
    const directory = process.argv[1];
    const workspacePath = join(directory, 'workspace');
    const configPath = join(directory, '.lcode', 'cli', 'config.json');
    await mkdir(join(directory, '.lcode', 'cli'), { recursive: true });
    for (const name of ['sample', 'second']) {
      const root = join(workspacePath, '.lcode', 'skills', name);
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'SKILL.md'), '---\\nname: ' + name + '\\ndescription: fixture\\n---\\nfixture body');
    }
    const path = join(workspacePath, '.lcode', 'skills', 'sample', 'SKILL.md');
    await writeFile(configPath, JSON.stringify({
      skill: { [path]: { enable: false } },
      skills: { metadataBudget: 1234 }, custom: { retained: true }
    }));
    const service = createSkillsService({ isDesktopRuntime: false });
    const listed = await service.list({ workspacePath });
    const sample = listed.skills.find(s => s.name === 'sample');
    const second = listed.skills.find(s => s.name === 'second');
    assert.equal(sample.mode, 'disabled');
    for (const mode of ['manual','on-demand', 'disabled', 'auto']) {
      await service.setMode({ workspacePath, skillId: sample.id, mode });
      const fresh = createSkillsService({ isDesktopRuntime: false });
      const skill = (await fresh.list({ workspacePath })).skills.find(s => s.id === sample.id);
      assert.equal(skill.mode, mode);
      assert.equal(skill.enabled, mode !== 'disabled');
    }
    await Promise.all([
      service.setMode({ workspacePath, skillId: sample.id, mode: 'manual' }),
      service.setMode({ workspacePath, skillId: second.id, mode: 'disabled' })
    ]);
    let persisted = JSON.parse(await readFile(configPath, 'utf8'));
    assert.equal(persisted.skills[path.replaceAll('\\\\', '/')].mode, 'manual');
    assert.equal(persisted.skills.metadataBudget, 1234);
    assert.equal(persisted.custom.retained, true);
    assert.equal(Object.keys(persisted.skill ?? {}).length, 0);
    const options = { workingDirectory: workspacePath, userConfigPath: configPath, env: process.env };
    const runtimeCatalog = await listLCodeSkills(options);
    assert.equal(runtimeCatalog.skills.find(s => s.name === 'sample').policy.allowImplicitInvocation, false);
    assert.ok(!runtimeCatalog.skills.some(s => s.name === 'second'));
    assert.equal((await inspectLCodeSkill({ ...options, name: 'sample' })).skill.content, 'fixture body');
    await assert.rejects(inspectLCodeSkill({ ...options, name: 'second' }), /Skill not found/);
    await assert.rejects(service.setMode({ workspacePath, skillId: sample.id, mode: 'sometimes' }));
    assert.equal(await readFile(configPath, 'utf8'), JSON.stringify(persisted, null, 2) + '\\n');
    await service.setEnabled({ workspacePath, skillId: sample.id, enabled: false });
    assert.equal((await service.list({ workspacePath })).skills.find(s => s.id === sample.id).mode, 'disabled');
    await service.setEnabled({ workspacePath, skillId: sample.id, enabled: true });
    assert.equal((await service.list({ workspacePath })).skills.find(s => s.id === sample.id).mode, 'auto');

    const declaration = '\\ufeff---\\r\\nname: sample\\r\\ndescription: fixture\\r\\n# usage\\r\\ndisable-model-invocation: true # manual\\r\\n---\\r\\nnew body';
    await writeFile(path, declaration);
    const check = async (expected) => {
      const fresh = createSkillsService({ isDesktopRuntime: false });
      const current = (await fresh.list({ workspacePath })).skills.find(s => s.id === sample.id);
      assert.equal(current.mode, expected);
      assert.equal(current.enabled, expected !== 'disabled');
      const item = (await listLCodeSkills(options)).skills.find(s => s.name === 'sample');
      if (expected === 'disabled') {
        assert.equal(item, undefined);
        await assert.rejects(inspectLCodeSkill({ ...options, name: 'sample' }), /Skill not found/);
      } else {
        assert.equal(item.policy.allowImplicitInvocation, expected === 'auto');
        assert.equal(item.policy.onDemand===true,expected==='on-demand');
        assert.equal((await inspectLCodeSkill({ ...options, name: 'sample' })).skill.content, 'new body');
      }
    };
    await check('auto');
    for (const [override, expected] of [[{enable:true}, 'auto'], [{enable:false}, 'disabled'], [{}, 'manual'], [undefined, 'manual']]) {
      const raw = JSON.stringify({ skill: { [path]: override } });
      await writeFile(configPath, raw);
      await check(expected);
      assert.equal(await readFile(configPath, 'utf8'), raw);
    }
    for (const mode of ['auto','on-demand', 'disabled', 'manual', 'auto']) {
      await service.setMode({ workspacePath, skillId: sample.id, mode });
      await check(mode);
    }
    assert.equal(await readFile(path, 'utf8'), declaration);
    await service.removeFromCommon({ workspacePath, skillId: sample.id });
    await mkdir(join(workspacePath, '.lcode', 'skills', 'sample'), { recursive: true });
    await writeFile(path, declaration);
    await check('manual');
  `;
  await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", source, directory],
    {
      env: {
        ...process.env,
        HOME: directory,
        USERPROFILE: directory,
        LCODE_DATA_BASE_DIR: directory,
      },
      windowsHide: true,
    },
  );
});
