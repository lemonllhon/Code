import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scanSkillFilesUnderRoot,
  scanSkillFilesUnderRootSync,
} from "../apps/lcode-cli/packages/adapters/src/skills/scan.ts";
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
