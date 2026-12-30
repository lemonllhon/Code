import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { getConfiguredDataBaseDir, setDataBaseDir } from "#src/foundation/paths.js";
import { createSettingsSyncService } from "#src/domains/settings/settings-sync/settingsSyncService.js";
import { createSkillsService } from "#src/domains/extensions/skills/skillsService.js";
import { createSkillSyncService } from "./skillSyncService.js";

async function writeSkill(base: string, folder: string, name: string) {
  const dir = join(base, folder, "skills", name);
  await mkdir(dir, { recursive: true });
  const path = join(dir, "SKILL.md");
  await writeFile(path, `---\nname: ${name}\ndescription: test\n---\n${name} body`);
  return path;
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-sync-data-")));
  const home = join(root, "home");
  const data = join(root, "data");
  const remote = join(root, "remote");
  const workspacePath = join(root, "workspace");
  const env = { HOME: home, USERPROFILE: home, LCODE_DATA_BASE_DIR: data };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  const previousBase = getConfiguredDataBaseDir();
  t.after(async () => {
    setDataBaseDir(previousBase);
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  await mkdir(workspacePath);
  await writeSkill(home, ".lcode", "old-profile");
  await writeSkill(home, ".agents", "old-compat");
  await writeSkill(data, ".lcode", "personal");
  await writeSkill(data, ".agents", "compat");
  return { home, data, remote, workspacePath };
}

test("manual skill import reads the selected external source and targets only the active user profile", async (t) => {
  const { home, data, workspacePath } = await fixture(t);
  const source = await writeSkill(home, ".codex", "external");
  const service = createSettingsSyncService({ settingService: {} as never });
  const result = await service.importSelected({
    workspacePath,
    selections: [
      {
        agent: "codexCli",
        category: "skills",
        sourceScope: "global",
        targetScope: "global",
        importMode: "copy",
      },
    ],
  });
  assert.equal(result.taskResults[0]?.importedCount, 1);
  const target = join(data, ".lcode", "skills", "external", "SKILL.md");
  assert.equal(await readFile(target, "utf8"), await readFile(source, "utf8"));
  await assert.rejects(stat(join(home, ".lcode", "skills", "external")), { code: "ENOENT" });
  const list = await createSkillsService({ isDesktopRuntime: true }).list({ workspacePath });
  assert.deepEqual(
    list.skills.filter((s) => s.scope === "user").map((s) => s.name),
    ["compat", "external", "personal"],
  );
});

test("skill sync exports only active roots and imports into the receiving Host profile with compatibility dedupe", async (t) => {
  const { home, remote } = await fixture(t);
  const service = createSkillSyncService();
  const { candidates } = await service.listLocalUserSkillCandidates();
  assert.deepEqual(
    candidates.map((item) => item.name),
    ["compat", "personal"],
  );
  const { archive, skills } = await service.exportSkillsArchive({
    skillIds: candidates.map((item) => item.id),
  });
  delete process.env.LCODE_DATA_BASE_DIR;
  setDataBaseDir(remote);
  await writeSkill(remote, ".agents", "compat");
  const { statuses } = await service.listRemoteUserSkillStatuses({
    skills,
    directoryNames: skills.map((s) => s.directoryName),
  });
  assert.deepEqual(
    statuses.map((s) => [s.directoryName, s.exists]),
    [
      ["compat", true],
      ["personal", false],
    ],
  );
  const { results } = await service.importSkillsArchive({ archive });
  assert.equal(results.find((r) => r.name === "compat")?.status, "skipped");
  assert.equal(results.find((r) => r.name === "personal")?.status, "synced");
  assert.match(
    await readFile(join(remote, ".lcode", "skills", "personal", "SKILL.md"), "utf8"),
    /personal body/u,
  );
  await assert.rejects(stat(join(remote, ".lcode", "skills", "compat")), { code: "ENOENT" });
  await assert.rejects(stat(join(home, ".lcode", "skills", "personal")), { code: "ENOENT" });
});
