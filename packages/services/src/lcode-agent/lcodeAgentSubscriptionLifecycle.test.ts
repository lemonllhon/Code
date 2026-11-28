import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { lcodeProtocolMethods } from "@lcode/shared";
import { V4_METHODS } from "@lcode/shared/lcode-protocol-v4";
import { runtimeMemoryBudget, RuntimeMemoryBudgetError } from "@lcode/shared/node";
import { getConversationWorkspaceDir, setDataBaseDir } from "../paths.js";
import { createLCodeAgentService } from "./lcodeAgentService.js";

test("the foreground no-project menu keeps its warm Agent without a conversation subscription", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-default-warm-"));
  setDataBaseDir(root);
  const workspace = { workspacePath: getConversationWorkspaceDir() };
  await mkdir(workspace.workspacePath, { recursive: true });
  let pressured = false;
  let leases = 0;
  t.mock.method(runtimeMemoryBudget, "acquire", async () => {
    if (pressured) throw new RuntimeMemoryBudgetError("agent", "system-pressure");
    leases++;
    return { heapMb: 256, release: () => leases-- };
  });
  const service = createLCodeAgentService({
    commandResolver: () => ({
      command: process.execPath,
      args: [
        "-e",
        `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const { id, method, params } = JSON.parse(line);
          const result = method === 'workspace/readPresentation'
            ? { workspace: params.workspace, mode: 'build', slashCommands: [] }
            : { idle: true };
          process.stdout.write(JSON.stringify({ id, result }) + '\\n');
        });
      `,
      ],
    }),
  });
  t.after(async () => {
    await service.disposeAllAndWait();
    setDataBaseDir(null);
    await rm(root, { recursive: true, force: true });
  });
  assert.equal((await service.readWorkspacePresentation(workspace)).mode, "build");
  pressured = true;
  await assert.rejects(service.readWorkspacePresentation({ workspacePath: root }), /memory budget/);
  assert.equal(await service.releaseIdleWorkspace?.(workspace), false);
  assert.equal(leases, 1);
  assert.equal((await service.readWorkspacePresentation(workspace)).mode, "build");
});

test(
  "existing subscription operations never start a replacement Agent",
  { timeout: 15_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-agent-subscription-fixture-"));
    setDataBaseDir(root);
    t.mock.method(runtimeMemoryBudget, "acquire", async () => ({ heapMb: 256, release() {} }));
    let launches = 0;
    const service = createLCodeAgentService({
      commandResolver: () => {
        launches++;
        return {
          command: process.execPath,
          args: [
            "-e",
            `const lines = require('node:readline').createInterface({ input: process.stdin });
          lines.on('line', (line) => {
            const { id, method } = JSON.parse(line);
            const reply = (result, done) =>
              process.stdout.write(JSON.stringify({ id, result }) + '\\n', done);
            if (method === ${JSON.stringify(lcodeProtocolMethods.processChildProcesses)}) {
              reply({ processes: [] }, () => process.exit(0));
            } else if ([${JSON.stringify(V4_METHODS.conversationSubscribe)}, ${JSON.stringify(V4_METHODS.conversationResync)}].includes(method)) {
              reply({ ack: { subscriptionId: "fixture-sub", logEpoch: "fixture-epoch", mode: "snapshot" } });
            } else {
              throw new Error("unexpected fixture request");
            }
          });
          lines.on('close', () => process.exit(0));`,
          ],
        };
      },
    });
    t.after(async () => {
      await service.disposeAllAndWait();
      setDataBaseDir(null);
      await rm(root, { recursive: true, force: true });
    });
    const retired = Promise.withResolvers<void>();
    service.onAgentRuntimeLifecycle?.(({ state }) => {
      if (state === "unavailable") retired.resolve();
    });
    const target = { workspacePath: root };
    const { ack } = await service.subscribeSessionsIndexV4(target);
    const route = { ...target, subscriptionId: ack.subscriptionId, base: null };
    assert.equal(
      (await service.resyncSessionsIndexV4(route)).ack.subscriptionId,
      ack.subscriptionId,
    );
    await service.collectLocalRuntimeChildProcesses();
    await retired.promise;
    await assert.rejects(service.resyncSessionsIndexV4(route), /fault.subscription.notOwned/);
    await service.unsubscribeSessionsIndexV4(route);
    assert.equal(launches, 1);
    await service.subscribeSessionsIndexV4(target);
    assert.equal(launches, 2);
  },
);
