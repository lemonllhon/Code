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
import { parseCommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { createProtocolCheckoutExecutionPort } from "./checkout-execution-port.js";
import { adoptSourceCheckout } from "./source-checkout-branch.js";
import { V4CommandExecutor } from "../lcode-protocol-v4/commands/executor.js";
import type { V4CommandCoreHost } from "../lcode-protocol-v4/commands/types.js";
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
    workspacePath,
    sessionId,
    getStore: () => store,
    async createSiblingSession() {
      const siblingId = createSessionId();
      await store.createSession({
        id: siblingId,
        projectID: "source-checkout-fixture" as ProjectId,
        slug: siblingId,
        directory: workspacePath,
        path: workspacePath,
        title: "Sibling source checkout fixture",
        version: "fixture",
      });
      return {
        siblingId,
        acquire: (turnId: string) => {
          const context = {
            requestClient: async (method: string) => {
              calls.push(method);
              return method === lcodeProtocolMethods.checkoutAcquireWriter
                ? { permitId: "permit-sibling" }
                : { released: true };
            },
            deps: { sessionStore: store },
          } as unknown as LCodeProtocolAgentServerContext;
          return createProtocolCheckoutExecutionPort(context, {
            workspacePath,
            workspaceKey: workspacePath,
          }).acquire({ sessionId: siblingId, turnId, signal: new AbortController().signal });
        },
      };
    },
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

test("branch switch during a session's own turn syncs on release without unlocking sibling sessions", async (t) => {
  const { git, acquire, createSiblingSession, reopen } = await createCheckoutFixture(t);
  await git("init", "-b", "first");
  await git("commit", "--allow-empty", "-m", "initial");

  const sibling = await createSiblingSession();
  await (await sibling.acquire("sibling-first")).release();

  // 本会话持有独占许可期间由 Agent 执行切分支，释放前应同步本会话的 source_checkout 基准。
  const lease = await acquire("turn-with-switch");
  await git("switch", "-c", "second");
  await lease.release();

  reopen();
  await (await acquire("turn-after-switch")).release();
  // 其他仍停留在 first 分支的源目录会话继续受外部切分支保护。
  await assert.rejects(sibling.acquire("sibling-blocked"), /Git checkout changed.*first.*second/);
});

test("adoptSourceCheckout explicitly updates the session checkout baseline after external switch", async (t) => {
  const { git, acquire, workspacePath, sessionId, getStore, reopen } =
    await createCheckoutFixture(t);
  await git("init", "-b", "first");
  await git("commit", "--allow-empty", "-m", "initial");
  await (await acquire("first-turn")).release();

  await git("switch", "-c", "second");
  await assert.rejects(acquire("blocked-turn"), /Git checkout changed.*first.*second/);

  const adopted = await adoptSourceCheckout(
    getStore(),
    sessionId,
    workspacePath,
    new AbortController().signal,
  );
  assert.equal(adopted, "second");

  reopen();
  await (await acquire("adopted-turn")).release();
});

test("v4 adoptSourceCheckout command parses strictly, updates idle source session, and rejects busy/bound sessions", async () => {
  const parsed = parseCommandEnvelope({
    commandId: "cmd-adopt-1",
    clientId: "client-1",
    sessionId: "sess-1",
    type: "adoptSourceCheckout",
    payload: {},
    issuedAt: Date.now(),
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const invalid = parseCommandEnvelope({
    commandId: "cmd-adopt-bad",
    clientId: "client-1",
    sessionId: "sess-1",
    type: "adoptSourceCheckout",
    payload: { branch: "main" },
    issuedAt: Date.now(),
  });
  assert.equal(invalid.ok, false);

  let mode: "adopted" | "not_source_checkout" | "busy" = "adopted";
  let adoptedSessionId: string | undefined;
  let activeAbortController: AbortController | undefined;
  const executor = new V4CommandExecutor({
    getRecord: (id) =>
      id === "sess-1"
        ? ({
            app: { sessionId: id },
            workspace: { workspacePath: "/fixture" },
            persistence: "immediate",
            activeAbortController,
          } as ReturnType<V4CommandCoreHost["getRecord"]>)
        : undefined,
    adoptSourceCheckout: async (id) => {
      adoptedSessionId = id;
      return mode;
    },
  });
  assert.equal(executor.supports("adoptSourceCheckout"), true);
  assert.equal(await executor.execute(parsed.envelope), undefined);
  assert.equal(adoptedSessionId, "sess-1");

  activeAbortController = new AbortController();
  await assert.rejects(executor.execute(parsed.envelope), /Cannot adopt source checkout/);

  activeAbortController = undefined;
  mode = "not_source_checkout";
  await assert.rejects(executor.execute(parsed.envelope), /bound worktree/);
});
