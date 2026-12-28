import assert from "node:assert/strict";
import test from "node:test";
import { isExploreToolCall } from "./exploreToolCall.js";

test("isExploreToolCall rejects build, test, typecheck, release and git/wc inspection commands", () => {
  const nonExploreCommands = [
    'cd /e/Biancheng/Ai/zcode-full && export PATH="/node:/usr/bin" && node scripts/check-workspace-freshness.mjs; echo "FRESHNESS_EXIT=$?"',
    "cd /e/Biancheng/Ai/zcode-full && node scripts/build-auth-plugin-worker.mjs && git diff --stat",
    'cd /e/Biancheng/Ai/zcode-full && node scripts/verify-release-inputs.mjs --source=HEAD 2>&1 | tail -10; echo "INPUTS_EXIT=$?"',
    "cd /e/Biancheng/Ai/zcode-full && node --import tsx --test apps/lcode-cli/packages/core/src/memory/session-memory-command.test.ts 2>&1 | tail -25",
    "cd /e/Biancheng/Ai/zcode-full && pnpm typecheck 2>&1 | tail -12",
    "cd /e/Biancheng/Ai/zcode-full && node scripts/prepare-release.mjs --no-freshness --version=7.0.0 --format --stage && git status --short",
    "cd /e/Biancheng/Ai/zcode-full && git diff v6.9.9..HEAD -- specs/a.md | head -220",
    'cd /e/Biancheng/Ai/zcode-full && git diff --name-only v6.9.9..HEAD | grep -E "test|spec"',
    "wc -c worker-source.ts && git rev-parse HEAD:worker-source.ts",
    `node -e "console.log('git diff v6.9.9..HEAD')"`,
    "cat foo.txt > bar.txt",
    'for f in *.ts; do node --test "$f"; done',
  ];

  for (const command of nonExploreCommands) {
    assert.equal(
      isExploreToolCall({ kind: "Bash", input: { command } }),
      false,
      `expected non-explore for: ${command}`,
    );
  }
});

test("isExploreToolCall still accepts pure local file/text/directory exploration queries", () => {
  const exploreCommands = [
    'rg "conversationWorkOverview" packages/ui/src',
    'git grep -n "exploreToolCall" packages/ui/src',
    "ls -la packages/ui && cat README.md",
    'for f in *.md; do head -n 5 "$f"; done',
    'Get-ChildItem -Path src | Select-String "toolCall"',
  ];

  for (const command of exploreCommands) {
    assert.equal(
      isExploreToolCall({ kind: "Bash", input: { command } }),
      true,
      `expected explore for: ${command}`,
    );
  }
});
