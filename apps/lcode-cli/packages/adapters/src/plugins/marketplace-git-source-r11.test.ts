import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  isPartialCloneUnsupportedError,
  normalizeGitSparsePath,
  resolveGitPluginSource,
} from "./marketplace-git-source.js";

const execFileAsync = promisify(execFile);

test("R11: normalizeGitSparsePath and isPartialCloneUnsupportedError validate paths and server filter errors", () => {
  assert.equal(normalizeGitSparsePath("/skills/demo/"), "skills/demo");
  assert.equal(normalizeGitSparsePath("skills\\nested\\demo"), "skills/nested/demo");
  assert.equal(normalizeGitSparsePath("../escape"), undefined);
  assert.equal(normalizeGitSparsePath("  "), undefined);

  assert.equal(
    isPartialCloneUnsupportedError(new Error("fatal: filtering not recognized by server")),
    true,
  );
  assert.equal(
    isPartialCloneUnsupportedError({
      stderr: "error: server does not support --filter; set uploadpack.allowFilter",
    }),
    true,
  );
  assert.equal(isPartialCloneUnsupportedError(new Error("Authentication failed")), false);
});

test("R11: resolveGitPluginSource checks out only the requested skill subdir from a local Git monorepo", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-r11-git-sparse-"));
  const work = join(root, "work");
  const bare = join(root, "repo.git");
  try {
    await mkdir(join(work, "skills", "target-skill"), { recursive: true });
    await mkdir(join(work, "heavy-assets"), { recursive: true });
    await writeFile(join(work, "skills", "target-skill", "SKILL.md"), "---\nname: target\n---\nOK\n");
    await writeFile(join(work, "heavy-assets", "big.bin"), Buffer.alloc(128 * 1024, 0x41));

    const git = (args: string[], cwd: string) =>
      execFileAsync("git", args, {
        cwd,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "LCode Test",
          GIT_AUTHOR_EMAIL: "test@example.invalid",
          GIT_COMMITTER_NAME: "LCode Test",
          GIT_COMMITTER_EMAIL: "test@example.invalid",
        },
        windowsHide: true,
      });

    await git(["init", "-b", "main"], work);
    await git(["add", "."], work);
    await git(["commit", "-m", "initial"], work);
    await git(["clone", "--bare", work, bare], root);

    const resolved = await resolveGitPluginSource({
      url: bare,
      ref: "main",
      path: "skills/target-skill",
    });
    try {
      const skillText = await readFile(join(resolved.path, "SKILL.md"), "utf8");
      assert.match(skillText, /name: target/u);
      // Unrequested heavy-assets sibling must NOT be materialized in the sparse checkout tree.
      await assert.rejects(stat(join(resolved.path, "..", "..", "heavy-assets", "big.bin")), {
        code: "ENOENT",
      });
    } finally {
      await resolved.cleanup?.();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
