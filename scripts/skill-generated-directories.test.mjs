import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scanSkillFilesUnderRoot,
  scanSkillFilesUnderRootSync,
} from "../apps/lcode-cli/packages/adapters/src/skills/scan.ts";
import { createNodeSkillAdapter } from "../apps/lcode-cli/packages/adapters/src/skills/index.ts";
import { walkSkillMarkdownPaths } from "../packages/services/src/domains/extensions/skills/skillDiscoveryWalk.ts";

test("Agent sync/async and Host scans consistently ignore generated Python and Node dependencies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "skill-generated-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ["actual", "node_modules", "venv", "site-packages", ".venv", ".system"]) {
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, dir, "SKILL.md"), "fixture");
  }
  const expected = [join(root, "actual", "SKILL.md"), join(root, ".system", "SKILL.md")].sort();
  assert.deepEqual((await scanSkillFilesUnderRoot(root)).sort(), expected);
  assert.deepEqual(scanSkillFilesUnderRootSync(root).sort(), expected);
  const paths = [];
  for await (const path of walkSkillMarkdownPaths(root)) paths.push(path);
  assert.deepEqual(paths.sort(), expected);
});

test("grouped skills in personal and project roots are searchable, plugin roots stay bounded", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "skill-grouped-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "team", "release", "SKILL.md");
  for (const dir of ["team/release", "team/node_modules/release", "1/2/3/4/5/6/7/8/9"]) {
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(
      join(root, dir, "SKILL.md"),
      "---\nname: release\ndescription: Release steps\nlcode-usage-mode: on-demand\n---\n\nReady",
    );
  }
  assert.deepEqual(await Array.fromAsync(walkSkillMarkdownPaths(root)), [file]);
  assert.deepEqual(await scanSkillFilesUnderRoot(root, { followSymbolicLinks: false }), []);
  const port = createNodeSkillAdapter({ skipUserConfig: true });
  for (const scope of ["project", "user"]) {
    const request = {
      workingDirectory: root,
      roots: [{ path: root, scope, source: "agents", priority: 0 }],
    };
    const { skills } = await port.discoverSkills({ ...request, includeSearchCategories: true });
    assert.deepEqual(
      skills.map((s) => s.path),
      [file],
    );
    assert.equal(skills[0].policy.onDemand, true);
    assert.match((await port.loadSkill({ ...request, name: "release" })).content, /Ready/);
  }
});
