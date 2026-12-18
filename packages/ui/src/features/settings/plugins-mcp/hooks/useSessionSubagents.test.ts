import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import type { LCodeSessionSubagentsResult } from "@lcode/shared";
import { useSessionSubagents } from "./useSessionSubagents.js";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function mountUseSessionSubagents(options: {
  listSessionSubagents: () => Promise<LCodeSessionSubagentsResult>;
  initialRefreshKey: number;
}) {
  const internals = Reflect.get(
    React,
    "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE",
  ) as { H: unknown };
  const slots: Array<{ value?: unknown; deps?: readonly unknown[]; cleanup?: () => void }> = [];
  let cursor = 0;
  let effects: Array<() => void> = [];
  let refreshKey = options.initialRefreshKey;
  const serviceContextValue = {
    lcodeAgentService: {
      listSessionSubagents: options.listSessionSubagents,
    },
  };
  const next = () => slots[cursor++] ?? (slots[cursor - 1] = {});
  const changed = (before: readonly unknown[] | undefined, after: readonly unknown[]) =>
    !before ||
    before.length !== after.length ||
    before.some((item, index) => !Object.is(item, after[index]));
  const dispatcher = {
    useContext() {
      return serviceContextValue;
    },
    useState(initial: unknown) {
      const slot = next();
      if (!("value" in slot)) slot.value = typeof initial === "function" ? initial() : initial;
      return [
        slot.value,
        (value: unknown) => {
          slot.value = typeof value === "function" ? value(slot.value) : value;
        },
      ];
    },
    useRef(initial: unknown) {
      const slot = next();
      if (!("value" in slot)) slot.value = { current: initial };
      return slot.value;
    },
    useMemo(factory: () => unknown, deps: readonly unknown[]) {
      const slot = next();
      if (changed(slot.deps, deps)) {
        slot.value = factory();
        slot.deps = deps;
      }
      return slot.value;
    },
    useCallback(callback: unknown, deps: readonly unknown[]) {
      return dispatcher.useMemo(() => callback, deps);
    },
    useEffect(effect: () => void | (() => void), deps: readonly unknown[]) {
      const slot = next();
      if (changed(slot.deps, deps)) {
        slot.deps = deps;
        effects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect() ?? undefined;
        });
      }
    },
  };

  return {
    setRefreshKey(nextKey: number) {
      refreshKey = nextKey;
    },
    render() {
      cursor = 0;
      const previous = internals.H;
      internals.H = dispatcher;
      try {
        return useSessionSubagents({
          enabled: true,
          workspacePath: "/workspace/repo",
          sessionId: "sess_parent",
          refreshKey,
        });
      } finally {
        internals.H = previous;
      }
    },
    flushEffects() {
      const pending = effects;
      effects = [];
      for (const effect of pending) effect();
    },
    unmount() {
      for (const slot of slots) slot.cleanup?.();
    },
  };
}

test("useSessionSubagents runs a trailing refresh when revision advances while an RPC is in flight", async () => {
  const firstCall = createDeferred<LCodeSessionSubagentsResult>();
  const secondCall = createDeferred<LCodeSessionSubagentsResult>();
  let callCount = 0;

  const harness = mountUseSessionSubagents({
    initialRefreshKey: 1,
    listSessionSubagents: () => {
      callCount += 1;
      return callCount === 1 ? firstCall.promise : secondCall.promise;
    },
  });

  harness.render();
  harness.flushEffects();
  assert.equal(callCount, 1);

  // 第 1 次 RPC 在途期间，第 2、3 个子智能体连续完成触发 refreshKey 递增：合并为 1 次尾随重刷
  harness.setRefreshKey(2);
  harness.render();
  harness.flushEffects();
  harness.setRefreshKey(3);
  harness.render();
  harness.flushEffects();
  assert.equal(callCount, 1);

  firstCall.resolve({
    revision: 1,
    childSessionIds: ["child-1"],
    running: [],
    ended: {
      total: 1,
      items: [
        {
          childSessionId: "child-1",
          subagentType: "reviewer",
          title: "任务 1",
          status: "success",
          endedAt: 100,
        },
      ],
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  // 第 1 次结算后自动触发尾随重刷拉取最新目录
  assert.equal(callCount, 2);

  secondCall.resolve({
    revision: 3,
    childSessionIds: ["child-1", "child-2", "child-3"],
    running: [],
    ended: {
      total: 3,
      items: [
        {
          childSessionId: "child-3",
          subagentType: "reviewer",
          title: "任务 3",
          status: "success",
          endedAt: 300,
        },
        {
          childSessionId: "child-2",
          subagentType: "reviewer",
          title: "任务 2",
          status: "success",
          endedAt: 200,
        },
        {
          childSessionId: "child-1",
          subagentType: "reviewer",
          title: "任务 1",
          status: "success",
          endedAt: 100,
        },
      ],
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  const latest = harness.render();
  assert.equal(latest.revision, 3);
  assert.equal(latest.ended.total, 3);
  assert.deepEqual(
    latest.ended.items.map((item) => item.childSessionId),
    ["child-3", "child-2", "child-1"],
  );
  harness.unmount();
});
