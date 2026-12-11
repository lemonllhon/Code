import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDirectoryRuleSuggestions } from "@lcode/shared/node";
import type { TurnInputIntentMetadata } from "@lcode/contracts";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

test("independent completed inputs propose a scoped rule with project memory disabled", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rule-complete-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scope = { directory: root };
  const suggestions = createDirectoryRuleSuggestions(join(root, "profile", "library.json"));
  await suggestions.change(scope, { type: "enable", enabled: true });
  const { runtime } = createMockRuntime(
    { workingDirectory: root, memory: { enabled: false } },
    undefined,
    undefined,
    {
      contextSourcePort: {
        recordDirectoryCorrection: suggestions.record,
        resolveContextSources: async () => {
          throw new Error("unexpected context refresh");
        },
      },
    },
  );
  const text = "请改用工作区锁文件";
  for (const id of ["one", "two"]) {
    await executeTurnCommand.call(runtime, text, undefined, {
      intent: { kind: "sendText", text, sourceCommandId: id } as TurnInputIntentMetadata,
    });
  }
  assert.equal((await suggestions.read(scope)).pending[0]?.count, 2);
  await assert.rejects(readFile(join(root, "AGENTS.md")), { code: "ENOENT" });
});
