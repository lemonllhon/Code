import assert from "node:assert/strict";
import test from "node:test";
import { CaBundleCache } from "./network-helpers.js";
import type { UpstreamCallbacks } from "./seal-client.js";
import { dispatchSealedUpstream } from "./upstream-bridge.js";

function fixture(start: (callbacks: UpstreamCallbacks) => () => void) {
  return {
    upId: 1,
    req: { u: "fixture", m: "POST", h: {}, b: new Uint8Array() },
    seal: { startUpstream: (_: object, callbacks: UpstreamCallbacks) => start(callbacks) },
    getWorker: () => undefined,
    caCache: new CaBundleCache(),
    upstreamAborts: new Map<number, () => void>(),
    networkOptions: {
      async resolveNetwork() {
        return { forceDirect: true };
      },
    },
  };
}

for (const phase of ["network", "certificates"] as const) {
  test("abort during " + phase + " preparation cannot launch a late upstream write", async () => {
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const events: string[] = [];
    const params = fixture(() => {
      events.push("sent");
      return () => events.push("aborted");
    });
    params.networkOptions.resolveNetwork = async () => {
      if (phase === "network") {
        entered.resolve();
        await resume.promise;
      }
      return { forceDirect: true };
    };
    params.caCache.resolve = async () => {
      events.push("certificates");
      entered.resolve();
      await resume.promise;
      return new Uint8Array();
    };
    const work = dispatchSealedUpstream(params);
    await entered.promise;
    const cancel = params.upstreamAborts.get(1);
    params.upstreamAborts.delete(1);
    cancel?.();
    resume.resolve();
    await work;
    assert.deepEqual(events, phase === "network" ? [] : ["certificates"]);
    assert.equal(params.upstreamAborts.size, 0);
  });
}

test("disposal during configuration and a stale callback cannot affect a replacement", async () => {
  const resume = Promise.withResolvers<{ forceDirect: boolean }>();
  const params = fixture(() => assert.fail("disposed operation dispatched"));
  params.networkOptions.resolveNetwork = () => resume.promise;
  const work = dispatchSealedUpstream(params);
  for (const cancel of params.upstreamAborts.values()) cancel();
  params.upstreamAborts.clear();
  const replacement = () => {};
  params.upstreamAborts.set(1, replacement);
  resume.resolve({ forceDirect: true });
  await work;
  assert.equal(params.upstreamAborts.get(1), replacement);
});

test("a synchronous write failure cannot leave a stale cancellation registration", async () => {
  const params = fixture((callbacks) => {
    callbacks.onError("failed", false);
    return () => assert.fail("already finished");
  });
  await dispatchSealedUpstream(params);
  assert.equal(params.upstreamAborts.size, 0);
});

test("a synchronous exception does not leak the registration or report a safe retry", async () => {
  const sent: unknown[] = [];
  const params = fixture(() => {
    throw new Error("private connection details");
  });
  await dispatchSealedUpstream({
    ...params,
    getWorker: () => ({
      postMessage: (value: unknown) => {
        sent.push(value);
      },
    }),
  });
  assert.equal(params.upstreamAborts.size, 0);
  assert.deepEqual(sent, [{ t: "uerr", id: 1, message: "Upstream dispatch failed" }]);
});

test("a late network configuration failure after cancellation emits no response", async () => {
  const params = fixture(() => assert.fail("cancelled operation dispatched"));
  const resume = Promise.withResolvers<{ forceDirect: boolean }>();
  params.networkOptions.resolveNetwork = () => resume.promise;
  const work = dispatchSealedUpstream({
    ...params,
    getWorker: () => assert.fail("unexpected response"),
  });
  params.upstreamAborts.get(1)?.();
  resume.reject(new Error("unavailable"));
  await work;
  assert.equal(params.upstreamAborts.size, 0);
});

test("a live write remains cancellable until completion", async () => {
  let cancelled = 0;
  const params = fixture(() => () => {
    cancelled++;
  });
  await dispatchSealedUpstream(params);
  const cancel = params.upstreamAborts.get(1);
  assert.ok(cancel);
  params.upstreamAborts.delete(1);
  cancel();
  assert.equal(cancelled, 1);
});
