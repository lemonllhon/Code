import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  LCODE_PROMPT_LIBRARY_FILE_ENV,
} from "@lcode/shared";
import { createWorkspacePromptPolicyReader } from "./workspace-prompt-policy.js";

test("an open runtime observes atomic settings commits for its own workspace", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "prompt-policy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "prompts.json");
  const env = { [LCODE_PROMPT_LIBRARY_FILE_ENV]: path };
  const first = createWorkspacePromptPolicyReader("remote-a", env)!;
  const second = createWorkspacePromptPolicyReader("remote-b", env)!;
  assert.deepEqual(await first(), { enabled: true, instruction: null });
  const library = applyPromptLibraryChange(
    emptyPromptLibrary(),
    {
      kind: "setProjectPromptAutoApply",
      project: "remote-a",
      enabled: false,
    },
    "unused",
  );
  await writeFile(path, JSON.stringify(library));
  assert.equal((await first()).enabled, false);
  assert.equal((await second()).enabled, true);
  const updated = applyPromptLibraryChange(
    library,
    {
      kind: "setProjectPromptAutoApply",
      project: "remote-a",
      enabled: true,
    },
    "unused",
  );
  const replacement = join(directory, "next.json");
  await writeFile(replacement, JSON.stringify(updated));
  await rename(replacement, path);
  assert.equal((await first()).enabled, true);
});
