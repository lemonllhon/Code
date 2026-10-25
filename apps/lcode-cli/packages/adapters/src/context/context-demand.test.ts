import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeContextSourceAdapter } from "./index.js";

test("default context leaves Git unknown while retaining project instructions and explicit environment", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "context-demand-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".git"));
  await writeFile(join(root, "AGENTS.md"), "Keep the fixture project rules.");
  await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { check: "fixture" } }));
  const adapter = createNodeContextSourceAdapter({ env: {} });
  const request = {
    workingDirectory: root,
    userInstructions: { workingDirectory: root, projectRoot: root },
  };
  const result = await adapter.resolveContextSources(request);
  assert.equal(result.envInfo.isGitRepository, undefined);
  assert.equal(result.envInfo.gitStatus, undefined);
  assert.equal(result.envInfo.gitBranch, undefined);
  assert.match(result.userInstructions!.content, /fixture project rules/);
  assert.equal(result.projectContext!.scripts!.check, "fixture");
  const explicit = { ...result.envInfo, isGitRepository: true, gitBranch: "fixture-branch" };
  assert.deepEqual(
    (await adapter.resolveContextSources({ ...request, envInfo: explicit })).envInfo,
    explicit,
  );
});
