import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { inspectDirectoryInstructions } from "./instructionFiles.js";

test("automatic rules use a member's nearest source and verified project facts", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "directory-instructions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const primary = join(root, "primary");
  const member = join(root, "member");
  const child = join(member, "child");
  await Promise.all([mkdir(primary), mkdir(child, { recursive: true })]);
  await writeFile(join(root, "AGENTS.md"), "outside scope");
  await writeFile(join(primary, "AGENTS.md"), "primary rules");
  await writeFile(join(member, "package.json"), JSON.stringify({ scripts: { check: "check" } }));
  await writeFile(join(member, "pnpm-lock.yaml"), "");
  const facts = await inspectDirectoryInstructions(child, member);
  assert.equal(facts.status, "facts");
  assert.deepEqual(facts.facts?.scripts, ["check"]);
  assert.equal(facts.facts?.packageManager, "pnpm");
  await writeFile(join(child, "AGENTS.md"), "member rules");
  const rule = await inspectDirectoryInstructions(child, member);
  assert.equal(rule.content, "member rules");
  assert.equal(basename(rule.path!), "AGENTS.md");
  assert.ok(rule.revision);
  assert.equal((await inspectDirectoryInstructions(primary, member)).status, "unavailable");
  const escaped = join(member, "alias");
  await symlink(primary, escaped, "junction");
  assert.equal((await inspectDirectoryInstructions(escaped, member)).status, "unavailable");
});

test("explicit supplements deliver ancestors in order and pin their revisions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rule-inheritance-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const child = join(root, "cli");
  const leaf = join(child, "runtime");
  await mkdir(leaf, { recursive: true });
  await writeFile(join(root, "AGENTS.md"), "global guidance");
  await writeFile(join(child, "AGENTS.md"), "<!-- lcode:inherit -->\npackage guidance");
  await writeFile(join(leaf, "AGENTS.md"), "<!-- lcode:inherit -->\nlocal guidance");
  await mkdir(join(root, ".git"));
  assert.doesNotMatch(
    (await inspectDirectoryInstructions(leaf, child)).content!,
    /global guidance/,
  );
  const rules = await inspectDirectoryInstructions(leaf, root);
  assert.match(rules.content!, /global guidance[\s\S]*package guidance[\s\S]*local guidance/);
  await writeFile(join(root, "AGENTS.md"), "updated");
  assert.notEqual((await inspectDirectoryInstructions(leaf, root)).revision, rules.revision);
  await writeFile(join(child, "AGENTS.md"), "old style");
  assert.doesNotMatch((await inspectDirectoryInstructions(leaf, root)).content!, /updated/);
});
