import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, mkdir, symlink, rm, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { goalAcceptanceSchema } from "../packages/shared/src/domains/session/goal-evidence.ts";
const script = fileURLToPath(
  new URL(
    "../apps/lcode-cli/plugins/lemon-workflow-plugin/scripts/project-verification.mjs",
    import.meta.url,
  ),
);
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "lcode-verification-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = async (...args) =>
    JSON.parse(
      (await promisify(execFile)(process.execPath, [script, ...args], { cwd, windowsHide: true }))
        .stdout,
    );
  await writeFile(join(cwd, "index.ts"), "version one");
  return { cwd, run };
}
test("scan, draft and audit do not execute scripts, hide script bodies and detect drift", async (t) => {
  const { cwd, run } = await fixture(t);
  const pkg = join(cwd, "package.json");
  await writeFile(
    pkg,
    JSON.stringify({
      packageManager: "pnpm@10.34.6",
      scripts: {
        test: "node -e \"require('fs').writeFileSync('executed','secret-marker')\"",
        "test;echo": "exit 1",
        start: "node index.ts",
      },
    }),
  );
  const scan = await run("scan");
  assert.equal(scan.status, "not-run");
  assert.deepEqual(
    scan.checks.map((row) => row.command),
    ["pnpm run test"],
  );
  assert.doesNotMatch(JSON.stringify(scan), /secret-marker/);
  const { acceptance, lock, recipe } = await run("draft", "test", "index.ts");
  assert.match(recipe, /disable-model-invocation: true/u);
  assert.match(recipe, /pnpm run test/u);
  assert.doesNotMatch(recipe, /secret-marker/);
  const parsed = goalAcceptanceSchema.parse(acceptance);
  assert.deepEqual(parsed.requirements[0].inputPaths, ["package.json", "index.ts"]);
  assert.equal(parsed.requirements[0].command, "pnpm run test");
  assert.equal(parsed.requirements[0].source, "Bash");
  const dir = join(cwd, ".lcode", "skills", "verify-project");
  await mkdir(dir, { recursive: true });
  const save = (name, data) => writeFile(join(dir, name), JSON.stringify(data));
  await save("acceptance.json", acceptance);
  await save("verification-lock.json", lock);
  assert.equal((await run("audit")).status, "unknown");
  await writeFile(join(dir, "SKILL.md"), recipe);
  const { validateSkill } =
    await import("../apps/lcode-cli/plugins/skill-creator-plugin/skills/skill-creator/scripts/validate-skill.mjs");
  assert.deepEqual((await validateSkill(dir)).errors, []);
  assert.equal((await run("audit")).status, "not-run");
  await writeFile(join(cwd, "index.ts"), "version two");
  assert.equal((await run("audit")).status, "stale");
  await writeFile(join(cwd, "index.ts"), "version one");
  await save("acceptance.json", { ...acceptance, requirements: [] });
  assert.equal((await run("audit")).status, "stale");
  await save("acceptance.json", acceptance);
  await writeFile(pkg, '{"scripts":{"check":"node test"}}');
  assert.equal((await run("audit")).status, "stale");
  await assert.rejects(stat(join(cwd, "executed")), { code: "ENOENT" });
});
test("unknown, incomplete, untrusted and missing input cannot become verified", async (t) => {
  const { cwd, run } = await fixture(t);
  assert.deepEqual((await run("scan")).checks, []);
  assert.equal((await run("audit")).status, "unknown");
  await writeFile(join(cwd, "go.mod"), "module fixture");
  const scan = await run("scan");
  assert.equal(scan.checks[0].command, "go test ./...");
  const id = scan.checks[0].id;
  await assert.rejects(run("draft", id));
  for (const path of ["../x", ".git/config", "C:/outside", "missing", "./index.ts"])
    await assert.rejects(run("draft", id, path));
  await mkdir(join(cwd, "source"));
  await writeFile(join(cwd, "source", "value.go"), "package main");
  await symlink(
    join(cwd, "source"),
    join(cwd, "alias"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(run("draft", id, "alias/value.go"));
  await assert.rejects(run("draft", "unknown", "index.ts"));
  assert.equal(await readFile(join(cwd, "go.mod"), "utf8"), "module fixture");
});
