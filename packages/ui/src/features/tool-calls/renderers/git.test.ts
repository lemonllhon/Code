import assert from "node:assert/strict";
import test from "node:test";
import { messageInlineCodeClassName } from "@/features/conversation/markdown-elements/markdown-typography.js";
import { resolveToolCallIdentity } from "@/features/tool-calls/model/toolIdentity.js";
import { normalizeGitToolOutput, parseGitToolPresentation } from "./GitToolRenderer.js";

test("Git tool call resolves to dedicated git identity family", () => {
  const identity = resolveToolCallIdentity({
    toolName: "Git",
    kind: "Git",
    input: { action: "push", remote: "origin", refs: ["L-GO:refs/heads/main"] },
  });
  assert.equal(identity.toolName, "Git");
  assert.equal(identity.family, "git");
});

test("parseGitToolPresentation formats network and account actions cleanly", () => {
  const pushSameWorkspace = parseGitToolPresentation(
    {
      action: "push",
      cwd: "E:\\Biancheng\\Ai\\zcode-full\\",
      remote: "origin",
      refs: ["L-GO:refs/heads/main"],
    },
    "E:/Biancheng/Ai/zcode-full",
  );
  assert.equal(pushSameWorkspace.summaryText, "push origin L-GO:refs/heads/main");
  assert.equal(pushSameWorkspace.commandText, "git push origin L-GO:refs/heads/main");
  assert.equal(pushSameWorkspace.cwdLabel, undefined);

  const fetchOtherDir = parseGitToolPresentation(
    {
      action: "fetch",
      cwd: "E:/other/repo",
      remote: "upstream",
      flags: ["--prune", "--tags"],
    },
    "E:/Biancheng/Ai/zcode-full",
  );
  assert.equal(fetchOtherDir.summaryText, "fetch --prune --tags upstream");
  assert.equal(fetchOtherDir.commandText, "git fetch --prune --tags upstream");
  assert.equal(fetchOtherDir.cwdLabel, "E:/other/repo");

  const bind = parseGitToolPresentation({
    action: "bind",
    username: "lemon",
    auth: "ssh",
    url: "ssh://git@git.lemon.vin:24/repo.git",
  });
  assert.equal(bind.summaryText, "bind lemon (ssh) → ssh://git@git.lemon.vin:24/repo.git");
});

test("normalizeGitToolOutput extracts exit code and removes duplicate trailing Git exit code line", () => {
  const failed = normalizeGitToolOutput(
    "Exit code 128\nConnection closed by 101.20.237.250 port 24\nfatal: Could not read from remote repository.\nGit exit code: 128",
  );
  assert.equal(failed.exitCode, 128);
  assert.equal(
    failed.text,
    "Exit code 128\nConnection closed by 101.20.237.250 port 24\nfatal: Could not read from remote repository.",
  );

  const succeeded = normalizeGitToolOutput("8372bee9\trefs/tags/v6.0.9\nGit exit code: 0");
  assert.equal(succeeded.exitCode, 0);
  assert.equal(succeeded.text, "8372bee9\trefs/tags/v6.0.9");
});

test("messageInlineCodeClassName wraps long tokens cleanly without forcing break-all", () => {
  assert.match(messageInlineCodeClassName, /\[overflow-wrap:anywhere\]/);
  assert.match(messageInlineCodeClassName, /box-decoration-clone/);
  assert.match(messageInlineCodeClassName, /\bmx-px\b/);
  assert.doesNotMatch(messageInlineCodeClassName, /\bbreak-all\b/);
});
