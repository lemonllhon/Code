import assert from "node:assert/strict";
import test from "node:test";
import { createHostApiNetworkTransport } from "./network-transport.js";

test("createHostApiNetworkTransport evicts closed or UND_ERR_CLOSED dispatchers instead of pinning dead pool forever", async () => {
  let createdCount = 0;
  const createdDispatchers: Array<{
    id: number;
    closed: boolean;
    destroyed: boolean;
    closeCalls: number;
    destroyCalls: number;
  }> = [];

  const transport = createHostApiNetworkTransport(async () => ({ forceDirect: true }), {
    async createDispatcher() {
      const state = {
        id: ++createdCount,
        closed: false,
        destroyed: false,
        closeCalls: 0,
        destroyCalls: 0,
        async close() {
          this.closed = true;
          this.closeCalls += 1;
        },
        async destroy() {
          this.destroyed = true;
          this.destroyCalls += 1;
        },
      };
      createdDispatchers.push(state);
      return state as never;
    },
    async fetchWithDispatcher(_input, init) {
      const current = init.dispatcher as never as (typeof createdDispatchers)[number];
      if (current.closed || current.destroyed) {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("The client is closed"), {
            name: "ClientClosedError",
            code: "UND_ERR_CLOSED",
          }),
        });
      }
      return new Response(`ok-from-dispatcher-${current.id}`, { status: 200 });
    },
  });

  // 1. 首次调用创建 dispatcher #1 并正常响应
  const res1 = await transport.fetch("http://127.0.0.1:41234/v1/responses", {
    method: "POST",
    body: "{}",
  });
  assert.equal(await res1.text(), "ok-from-dispatcher-1");
  assert.equal(createdCount, 1);

  // 2. 模拟底层连接池在空闲或异常后已变为 closed 状态：获取阶段应直接识别并替换为 dispatcher #2
  createdDispatchers[0]!.closed = true;
  const res2 = await transport.fetch("http://127.0.0.1:41234/v1/responses", {
    method: "POST",
    body: "{}",
  });
  assert.equal(await res2.text(), "ok-from-dispatcher-2");
  assert.equal(createdCount, 2);

  // 3. 模拟派发瞬间抛出 UND_ERR_CLOSED：本次请求失败，但失效 dispatcher #2 被立即淘汰，下一次重试自动命中新建的 #3
  const originalFetch = transport.fetch;
  let injectRuntimeCloseOnce = true;
  const transport2 = createHostApiNetworkTransport(async () => ({ forceDirect: true }), {
    async createDispatcher() {
      const state = {
        id: ++createdCount,
        closed: false,
        destroyed: false,
        closeCalls: 0,
        destroyCalls: 0,
        async close() {
          this.closed = true;
          this.closeCalls += 1;
        },
        async destroy() {
          this.destroyed = true;
          this.destroyCalls += 1;
        },
      };
      createdDispatchers.push(state);
      return state as never;
    },
    async fetchWithDispatcher(_input, init) {
      const current = init.dispatcher as never as (typeof createdDispatchers)[number];
      if (injectRuntimeCloseOnce) {
        injectRuntimeCloseOnce = false;
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("The client is destroyed"), {
            name: "ClientDestroyedError",
            code: "UND_ERR_DESTROYED",
          }),
        });
      }
      return new Response(`ok-from-dispatcher-${current.id}`, { status: 200 });
    },
  });
  assert.ok(originalFetch);

  await assert.rejects(
    transport2.fetch("http://127.0.0.1:41234/v1/responses", { method: "POST", body: "{}" }),
  );
  const res3 = await transport2.fetch("http://127.0.0.1:41234/v1/responses", {
    method: "POST",
    body: "{}",
  });
  assert.equal(await res3.text(), "ok-from-dispatcher-4");

  await transport.disposeAndWait();
  await transport2.disposeAndWait();
});
