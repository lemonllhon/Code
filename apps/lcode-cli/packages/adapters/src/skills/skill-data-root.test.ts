import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeSkillAdapter } from "./index.js";

async function writeFixture(base: string, folder: string, name: string) {
  const dir = join(base, folder, "skills", name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: fixture\n---\n${name} body`,
  );
}

test("both user skill roots honor the active profile and explicit overrides without scanning the previous home", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-skill-data-"));
  const home = join(dir, "home");
  const configured = join(dir, "data with spaces");
  const explicit = join(dir, "override");
  const workingDirectory = join(dir, "project");
  const env = { HOME: home, USERPROFILE: home, LCODE_DATA_BASE_DIR: configured };
  const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  await writeFixture(home, ".lcode", "previous");
  await writeFixture(home, ".agents", "previous-compat");
  await writeFixture(configured, ".lcode", "personal");
  await writeFixture(configured, ".agents", "compat");
  await writeFixture(explicit, ".lcode", "explicit");
  await writeFixture(explicit, ".agents", "explicit-compat");
  await writeFixture(workingDirectory, ".lcode", "project");
  const request = { workingDirectory };
  const names = async (adapter = createNodeSkillAdapter()) =>
    (await adapter.discoverSkills(request)).skills.map((item) => item.name);
  assert.deepEqual(await names(), ["compat", "personal", "project"]);
  assert.equal(
    (await createNodeSkillAdapter().loadSkill({ ...request, name: "personal" })).content,
    "personal body",
  );
  assert.deepEqual(
    await names(createNodeSkillAdapter({ env: { LCODE_DATA_BASE_DIR: explicit } })),
    ["explicit", "explicit-compat", "project"],
  );
  assert.deepEqual(await names(createNodeSkillAdapter({ homeDirectory: explicit, env })), [
    "explicit",
    "explicit-compat",
    "project",
  ]);
  assert.deepEqual(await names(createNodeSkillAdapter({ env: { LCODE_DATA_BASE_DIR: "  " } })), [
    "previous",
    "previous-compat",
    "project",
  ]);
  assert.deepEqual(await names(createNodeSkillAdapter({ includeLcodeSkills: false })), []);
  assert.deepEqual(
    (await createNodeSkillAdapter().discoverSkills({ ...request, roots: [] })).skills,
    [],
  );
});
