import assert from "node:assert/strict";
import test from "node:test";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHostGitAccountOperator } from "./gitAccountHost.js";
import type { GitManagementOwner } from "./gitManagementService.js";
import type { GitRepositoryAuthentication } from "@lcode/shared";

test("inspect projects its current authorized snapshot once and never discovers accounts twice", async () => {
  const cwd = await realpath(tmpdir());
  let reads = 0;
  let username = "fixture-one";
  const snapshot = (): GitRepositoryAuthentication => ({
    revision: "fixture-revision",
    choices: [
      {
        key: "saved-fixture",
        name: username,
        username,
        serverUrl: "https://example.invalid",
        auth: "token",
        provider: "gitlab",
      },
    ],
    remotes: [
      {
        name: "origin",
        urls: [
          { url: "https://example.invalid/repo.git", selection: "saved-fixture", stale: false },
        ],
      },
    ],
  });
  const owner = {
    getRepositoryAuthentication: async () => {
      reads++;
      return snapshot();
    },
    readRepositoryContext: async () =>
      assert.fail("must derive the same snapshot without another discovery"),
  } as unknown as GitManagementOwner;
  const inspect = createHostGitAccountOperator(owner, async () => [cwd]);
  for (const name of ["fixture-one", "fixture-two"]) {
    username = name;
    const result = await inspect(
      { workspacePath: cwd, workspaceKey: cwd },
      {
        sessionId: "fixture-session",
        workspace: { workspacePath: cwd, workspaceKey: cwd },
        operation: { action: "inspect", cwd, url: "https://example.invalid/repo.git" },
      },
      () => true,
    );
    assert.equal(result.status, "ok");
    if (result.status === "ok")
      assert.equal(result.repository.remotes[0]!.authentication.account!.username, name);
  }
  assert.equal(reads, 2, "new operations still read fresh Host facts");
});

test("bind projects the committed CAS snapshot instead of rereading or returning its pre-bind revision", async () => {
  const cwd = await realpath(tmpdir());
  let reads = 0,
    binds = 0;
  const snapshot: GitRepositoryAuthentication = {
    revision: "before",
    choices: [
      {
        key: "fixture",
        name: "Fixture",
        username: "fixture",
        serverUrl: "https://example.invalid",
        auth: "token",
        provider: "gitlab",
      },
    ],
    remotes: [
      {
        name: "origin",
        urls: [{ url: "https://example.invalid/repo.git", selection: "automatic", stale: false }],
      },
    ],
  };
  const owner = {
    getRepositoryAuthentication: async () => {
      reads++;
      return snapshot;
    },
    bindRepositoryAuthentication: async (input: {
      expectedRevision: string;
      selection: string;
    }) => {
      binds++;
      assert.equal(input.expectedRevision, "before");
      assert.equal(input.selection, "fixture");
      return {
        ...snapshot,
        revision: "committed",
        remotes: [
          {
            name: "origin",
            urls: [{ url: "https://example.invalid/repo.git", selection: "fixture", stale: false }],
          },
        ],
      };
    },
    readRepositoryContext: async () => assert.fail("no duplicate discovery"),
  } as unknown as GitManagementOwner;
  const scope = { workspacePath: cwd, workspaceKey: cwd };
  const result = await createHostGitAccountOperator(owner, async () => [cwd])(
    scope,
    {
      sessionId: "fixture",
      workspace: scope,
      operation: {
        action: "bind",
        cwd,
        url: "https://example.invalid/repo.git",
        username: "fixture",
        expectedRevision: "before",
      },
    },
    () => true,
  );
  assert.equal(result.status, "ok");
  if (result.status === "ok") {
    assert.equal(result.revision, "committed");
    assert.equal(result.repository.revision, "committed");
  }
  assert.equal(reads, 1);
  assert.equal(binds, 1);
});
