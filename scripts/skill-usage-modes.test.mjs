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
  for (const name of ["auto-sample", "manual-secret", "disabled-sample", "legacy-disabled"]) {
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
      [paths["disabled-sample"]]: { mode: "disabled" },
      [paths["legacy-disabled"]]: { enable: false },
    },
  });
  const adapter = createNodeSkillAdapter({
    disabledPaths: collectDisabledPaths(config.skillOverrides),
    manualPaths: collectManualPaths(config.skillOverrides),
  });
  const roots = [{ path: root, priority: 1, scope: "project", source: "agents" }];
  const request = { workingDirectory: directory, roots };
  const outcome = await adapter.discoverSkills(request);
  assert.deepEqual(
    outcome.skills.map((skill) => skill.name),
    ["auto-sample", "manual-secret"],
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
    ],
  );
  for (const metadataBudget of [20_000, 1]) {
    const content = buildSkillsSection({ outcome, metadataBudget }).content;
    assert.match(content, /auto-sample/);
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
    linked.skills.find((skill) => skill.name === "manual-secret")?.policy?.allowImplicitInvocation,
    false,
  );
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
    for (const mode of ['manual', 'disabled', 'auto']) {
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
  `;
  await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", source, directory],
    {
      env: { ...process.env, HOME: directory, USERPROFILE: directory },
      windowsHide: true,
    },
  );
});
