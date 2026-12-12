import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "@lcode/contracts";
import { projectContextForDefinition, type ProjectContextSnapshot } from "@lcode/shared";
import { InMemoryRuntimeTaskRegistry } from "../../runtime-task/registry.js";
import { acquireCheckoutExecutionLease } from "./checkout-execution-lease.js";

test("checkout lease remains held for background writers and is reused by the next turn", async () => {
  let acquired = 0;
  let released = 0;
  const registry = new InMemoryRuntimeTaskRegistry();
  const runtime = {
    sessionId: "s" as SessionId,
    runtimeTaskRegistry: registry,
    checkoutExecutionPort: {
      acquire: async () => {
        acquired++;
        return {
          release: async () => {
            released++;
          },
        };
      },
    },
  };
  const lease = await acquireCheckoutExecutionLease(
    runtime,
    "turn-1",
    new AbortController().signal,
  );
  registry.register({
    taskId: "preview",
    type: "local_bash",
    status: "running",
    keepAliveAfterTask: true,
  } as never);
  await lease?.release();
  assert.equal(released, 0);
  const next = await acquireCheckoutExecutionLease(runtime, "turn-2", new AbortController().signal);
  assert.equal(acquired, 1);
  registry.update("preview", (task) => ({ ...task, status: "completed" }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(released, 0);
  await next?.release();
  assert.equal(released, 1);
});

test("changed frozen scopes acquire their own permits while previous background writers retain theirs", async () => {
  const initial = projectContextForDefinition(
    { id: "p", name: "Project", primaryFolderPath: "/a", sourceFolderPaths: ["/a", "/b"] },
    { workspacePath: "/a" },
  );
  const requests: ProjectContextSnapshot[] = [];
  let released = 0;
  const registry = new InMemoryRuntimeTaskRegistry();
  const runtime = {
    sessionId: "s" as SessionId,
    runtimeTaskRegistry: registry,
    projectContextForTools: initial,
    checkoutExecutionPort: {
      acquire: async (request: { projectContext?: ProjectContextSnapshot }) => {
        requests.push(request.projectContext!);
        return {
          release: async () => {
            released++;
          },
        };
      },
    },
  };
  const old = await acquireCheckoutExecutionLease(runtime, "old", new AbortController().signal);
  registry.register({ taskId: "background", type: "local_agent", status: "running" } as never);
  await old?.release();
  const nextScope = { ...initial, revision: 2, members: [initial.members[0]!] };
  const next = await acquireCheckoutExecutionLease(
    runtime,
    "next",
    new AbortController().signal,
    nextScope,
  );
  assert.deepEqual(
    requests,
    [initial, nextScope],
    "use the input snapshot rather than previous runtime tool scope",
  );
  await next?.release();
  assert.equal(released, 0);
  registry.update("background", (task) => ({ ...task, status: "completed" }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(released, 2);
});

test("checkout lease releases when the last background writer settles without another turn", async () => {
  let released = 0;
  const registry = new InMemoryRuntimeTaskRegistry();
  const runtime = {
    sessionId: "s" as SessionId,
    runtimeTaskRegistry: registry,
    checkoutExecutionPort: {
      acquire: async () => ({
        release: async () => {
          released++;
        },
      }),
    },
  };
  const lease = await acquireCheckoutExecutionLease(runtime, "turn", new AbortController().signal);
  registry.register({ taskId: "child", type: "local_agent", status: "running" } as never);
  await lease?.release();
  assert.equal(released, 0);
  registry.update("child", (task) => ({ ...task, status: "failed" }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(released, 1);
});

test("cancelled waiters sharing an acquisition cannot execute or release another active writer", async () => {
  let grant!: () => void;
  const gate = new Promise<void>((resolve) => {
    grant = resolve;
  });
  let acquired = 0;
  let released = 0;
  const runtime = {
    sessionId: "s" as SessionId,
    runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
    checkoutExecutionPort: {
      acquire: async () => {
        acquired++;
        await gate;
        return {
          release: async () => {
            released++;
          },
        };
      },
    },
  };
  const first = acquireCheckoutExecutionLease(runtime, "first", new AbortController().signal);
  const abort = new AbortController();
  const second = acquireCheckoutExecutionLease(runtime, "second", abort.signal);
  const rejected = assert.rejects(second, /abort/i);
  abort.abort();
  grant();
  const lease = await first;
  await rejected;
  assert.equal(acquired, 1);
  assert.equal(released, 0);
  await lease?.release();
  assert.equal(released, 1);
});

test("a waiter uses its own signal after the host rejects the cancelled first acquisition", async () => {
  const first = new AbortController();
  const second = new AbortController();
  const reply = Promise.withResolvers<void>();
  const events: string[] = [];
  const runtime = {
    sessionId: "s" as SessionId,
    runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
    checkoutExecutionPort: {
      acquire: async ({ turnId, signal }: { turnId: string; signal: AbortSignal }) => {
        events.push(`acquire:${turnId}`);
        assert.equal(signal, turnId === "first" ? first.signal : second.signal);
        if (turnId === "first") await reply.promise;
        return {
          release: async () => {
            events.push(`release:${turnId}`);
          },
        };
      },
    },
  };
  const cancelled = assert.rejects(acquireCheckoutExecutionLease(runtime, "first", first.signal), {
    name: "AbortError",
  });
  const next = acquireCheckoutExecutionLease(runtime, "second", second.signal);
  first.abort();
  assert.deepEqual(events, ["acquire:first"]);
  reply.reject(first.signal.reason);
  const [, lease] = await Promise.all([cancelled, next]);
  assert.ok(lease);
  await lease.release();
  assert.deepEqual(events, ["acquire:first", "acquire:second", "release:second"]);
});

test("a waiter waits for a late grant to the cancelled first caller to be released before acquiring", async () => {
  const first = new AbortController();
  const second = new AbortController();
  const grant = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const finishRelease = Promise.withResolvers<void>();
  const events: string[] = [];
  const runtime = {
    sessionId: "s" as SessionId,
    runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
    checkoutExecutionPort: {
      acquire: async ({ turnId, signal }: { turnId: string; signal: AbortSignal }) => {
        events.push(`acquire:${turnId}`);
        assert.equal(signal, turnId === "first" ? first.signal : second.signal);
        if (turnId === "first") await grant.promise;
        return {
          release: async () => {
            events.push(`release:${turnId}`);
            if (turnId === "first") {
              releasing.resolve();
              await finishRelease.promise;
              events.push("released:first");
            }
          },
        };
      },
    },
  };
  const cancelled = assert.rejects(acquireCheckoutExecutionLease(runtime, "first", first.signal), {
    name: "AbortError",
  });
  const next = acquireCheckoutExecutionLease(runtime, "second", second.signal);
  first.abort();
  grant.resolve();
  await releasing.promise;
  assert.deepEqual(events, ["acquire:first", "release:first"]);
  finishRelease.resolve();
  const [, lease] = await Promise.all([cancelled, next]);
  assert.ok(lease);
  await lease.release();
  assert.deepEqual(events, [
    "acquire:first",
    "release:first",
    "released:first",
    "acquire:second",
    "release:second",
  ]);
});
