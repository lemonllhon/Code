import test from "node:test";
import assert from "node:assert/strict";
import { clearGitContextForModelStep, formatGitAgentContext } from "./turn-git-context.js";
import {
  filterTurnRecallOverlayEntries,
  withTurnRecallOverlaysDetached,
} from "./turn-loop-state.js";
import {
  createRuntimeUserEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";

import type { RegularTurnLoopState } from "./turn-loop-state.js";
import type { GitAgentContext } from "@lcode/shared";

const context = (username: string): GitAgentContext => ({
  status: "available",
  partial: false,
  repositories: [
    {
      workspacePath: "/repo",
      revision: username,
      status: "available",
      partial: false,
      remotes: [
        {
          name: "origin",
          url: "https://example.invalid/repo.git",
          authentication: {
            status: "selected",
            account: { name: username, username, provider: "gitlab" },
          },
        },
      ],
    },
  ],
});

test("background Git facts are silent by default and leave operational account rules to Git tools", () => {
  for (const value of [context("fixture-user"), { status: "unavailable" } as const]) {
    const text = formatGitAgentContext(value);
    assert.match(text, /silently/i);
    assert.match(text, /user asks/i);
    assert.match(text, /authentication/i);
    assert.doesNotMatch(text, /Compare user-approved|Use Git inspect\/bind|Use separate Git/);
  }
  const noGit: GitAgentContext = {
    status: "available",
    partial: false,
    repositories: [
      {
        workspacePath: "/plain-project",
        revision: null,
        status: "unavailable",
        partial: false,
        remotes: [],
      },
    ],
  };
  const text = formatGitAgentContext(noGit);
  assert.match(text, /Non-Git projects/);
  assert.match(text, /do not initialize/i);
  assert.match(text, /"status":"unavailable"/);
  assert.match(text, /"remotes":\[\]/);
});
test("ordinary steps clear stale Git overlays without changing memory or canonical history", async () => {
  const user = createRuntimeUserEntry("修改功能");
  const memory = systemReminderAttachmentEntry("memory_recall", "Conventional Commits");
  const state = {
    turnRequestState: {
      entries: [user, memory, systemReminderAttachmentEntry("git_context", "stale-account")],
      outputTokenContinuationCount: 0,
    },
  } as unknown as RegularTurnLoopState;
  clearGitContextForModelStep(state);
  assert.deepEqual(state.turnRequestState.entries, [user, memory]);
  assert.deepEqual(filterTurnRecallOverlayEntries(state.turnRequestState.entries), [user]);
  await withTurnRecallOverlaysDetached(state.turnRequestState, async () => {
    assert.deepEqual(state.turnRequestState.entries, [user]);
  });
  clearGitContextForModelStep(state);
  assert.deepEqual(state.turnRequestState.entries, [user, memory]);
});

test("legacy diagnostic formatting remains bounded", () => {
  const text = formatGitAgentContext(context("x".repeat(8000)));
  assert.ok(text.length < 11000);
  assert.match(text, /"partial":true/);
});
