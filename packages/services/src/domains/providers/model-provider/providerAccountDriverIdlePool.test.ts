import assert from "node:assert/strict";
import test from "node:test";
import type { AuthDriver, AuthDriverToolContinuationDiagnostic } from "@lcode/provider-node";
import { ProviderAccountDriverIdlePool } from "./providerAccountDriverIdlePool.js";

function createFakeDriver() {
  let activeContinuation = false;
  const idleListeners = new Set<() => void>();
  const diagnosticListeners = new Set<(d: AuthDriverToolContinuationDiagnostic) => void>();
  const driver: AuthDriver = {
    methods: async () => [],
    authorize: async () => {
      throw new Error("unused");
    },
    models: async () => [],
    fetch: async () => new Response("ok"),
    hasActiveToolContinuation: () => activeContinuation,
    onToolContinuationIdle: (listener) => {
      idleListeners.add(listener);
      return () => idleListeners.delete(listener);
    },
    onToolContinuationDiagnostic: (listener) => {
      diagnosticListeners.add(listener);
      return () => diagnosticListeners.delete(listener);
    },
  };
  return {
    driver,
    setActiveContinuation(next: boolean) {
      const prev = activeContinuation;
      activeContinuation = next;
      if (prev && !next) for (const listener of Array.from(idleListeners)) listener();
    },
    emitDiagnostic(diagnostic: AuthDriverToolContinuationDiagnostic) {
      for (const listener of Array.from(diagnosticListeners)) listener(diagnostic);
    },
    listenerCount: () => idleListeners.size + diagnosticListeners.size,
  };
}

test("idle pool retains driver while tool continuation is active and retires it after lease clears", async () => {
  const drivers = new Map<string, AuthDriver>();
  const retired: AuthDriver[] = [];
  const fake = createFakeDriver();
  drivers.set("conn-1", fake.driver);

  const pool = new ProviderAccountDriverIdlePool(drivers, {
    timeoutMs: 40,
    isClosed: () => false,
    isBusy: () => false,
    retire: (driver) => retired.push(driver),
  });
  pool.watch("conn-1", fake.driver);
  fake.setActiveContinuation(true);
  pool.schedule("conn-1");

  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(retired.length, 0);
  assert.equal(drivers.has("conn-1"), true);

  fake.emitDiagnostic({
    channel: "antigravity-cli",
    reason: "tool-id-mismatch",
    epochCount: 1,
    leasedEpochCount: 1,
    requestedToolCount: 1,
  });

  // 工具续接归零后自动重排空闲回收定时器，并在超时后正常回收释放常驻 Worker。
  fake.setActiveContinuation(false);
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(retired.length, 1);
  assert.equal(retired[0], fake.driver);
  assert.equal(drivers.has("conn-1"), false);
  assert.equal(fake.listenerCount(), 0);
  pool.dispose();
});

test("idle pool skips timer fire if tool continuation becomes active before deadline", async () => {
  const drivers = new Map<string, AuthDriver>();
  const retired: AuthDriver[] = [];
  const fake = createFakeDriver();
  drivers.set("conn-2", fake.driver);

  const pool = new ProviderAccountDriverIdlePool(drivers, {
    timeoutMs: 40,
    isClosed: () => false,
    isBusy: () => false,
    retire: (driver) => retired.push(driver),
  });
  pool.watch("conn-2", fake.driver);
  pool.schedule("conn-2");
  fake.setActiveContinuation(true);

  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(retired.length, 0);
  assert.equal(drivers.has("conn-2"), true);
  pool.dispose();
  assert.equal(fake.listenerCount(), 0);
});
