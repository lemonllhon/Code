import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import { createSessionId, type ProjectId } from "@lcode/contracts";
import { lcodeProtocolMethods } from "@lcode/shared";
import { createProtocolCheckoutExecutionPort } from "./checkout-execution-port.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";

const execFileAsync = promisify(execFile);

async function createCheckoutFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-source-checkout-"));
  const workspacePath = join(root, "source");
  await mkdir(workspacePath);
  const git = async (...args: string[]) => {
    await execFileAsync(
      "git",
      [
        "-c",
        "user.name=LCode",
        "-c",
        "user.email=lcode@example.test",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: workspacePath, windowsHide: true },
    );
  };
  const dbPath = join(root, "session.sqlite");
  let store = createSqliteSessionStore({ dbPath });
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const sessionId = createSessionId();
  await store.createSession({
    id: sessionId,
    projectID: "source-checkout-fixture" as ProjectId,
    slug: sessionId,
    directory: workspacePath,
    path: workspacePath,
    title: "Source checkout fixture",
    version: "fixture",
  });
  const calls: string[] = [];
  const acquire = (turnId: string, executionBindingId?: string) => {
    const context = {
      requestClient: async (method: string) => {
        calls.push(method);
        return method === lcodeProtocolMethods.checkoutAcquireWriter
          ? { permitId: "permit" }
          : { released: true };
      },
      deps: { sessionStore: store },
    } as unknown as LCodeProtocolAgentServerContext;
    return createProtocolCheckoutExecutionPort(context, {
      workspacePath,
      workspaceKey: workspacePath,
      executionBindingId,
    }).acquire({ sessionId, turnId, signal: new AbortController().signal });
  };
  return {
    git,
    calls,
    acquire,
    reopen() {
      store.close();
      store = createSqliteSessionStore({ dbPath });
    },
  };
}

test("source chat accepts new commits on the same branch and rejects an external branch switch after cold recovery", async (t) => {
  const { git, calls, acquire, reopen } = await createCheckoutFixture(t);
  await git("init", "-b", "first");
  await git("commit", "--allow-empty", "-m", "initial");
  await (await acquire("first-turn")).release();
  await git("commit", "--allow-empty", "-m", "same branch advances");
  await (await acquire("second-turn")).release();

  await git("switch", "-c", "second");
  reopen();
  await assert.rejects(acquire("blocked-turn"), /Git checkout changed.*first.*second/);
  assert.deepEqual(calls.slice(-2), [
    lcodeProtocolMethods.checkoutAcquireWriter,
    lcodeProtocolMethods.checkoutReleaseWriter,
  ]);

  await git("switch", "first");
  await (await acquire("restored-turn")).release();
});

test("detached source checkout is pinned to its commit", async (t) => {
  const { git, acquire } = await createCheckoutFixture(t);
  await git("init", "-b", "first");
  await git("commit", "--allow-empty", "-m", "initial");
  await git("switch", "--detach");
  await (await acquire("first-turn")).release();
  await git("commit", "--allow-empty", "-m", "new detached commit");
  await assert.rejects(acquire("blocked-turn"), /Git checkout changed.*detached HEAD/);
});

test("non-Git sources and bound worktrees can obtain their normal permits", async (t) => {
  const { git, acquire } = await createCheckoutFixture(t);
  await (await acquire("non-git")).release();
  await git("init", "-b", "first");
  await (await acquire("source-turn")).release();
  await git("commit", "--allow-empty", "-m", "initial");
  await git("switch", "-c", "second");
  await (await acquire("bound-turn", "existing-binding")).release();
});
