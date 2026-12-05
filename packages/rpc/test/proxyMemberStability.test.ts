import assert from "node:assert/strict";
import test from "node:test";
import { ChannelClient, ChannelServer } from "../src/channels.js";
import { Emitter, type Event } from "../src/foundation.js";
import { createQueuePair } from "../src/protocol.js";
import { ProxyChannel } from "../src/proxy-channel.js";
import type { IChannel } from "../src/ipc.js";

function connect<T extends object>(service: T, deferInit = false) {
  const [a, b] = createQueuePair();
  const server = new ChannelServer(b, "fixture", 1000, deferInit);
  server.registerChannel("fixture", ProxyChannel.fromService(service));
  const client = new ChannelClient(a);
  return {
    channel: client.getChannel("fixture"),
    client,
    service: ProxyChannel.toService<T>(client.getChannel("fixture")),
    server,
    dispose() {
      client.dispose();
      server.dispose();
    },
  };
}

test("ProxyChannel.toService caches method, dynamic event, and lazy event references per property", async () => {
  let listenCalls = 0;
  let callCount = 0;
  const emitter = new Emitter<string>();
  const channel: IChannel = {
    async call<T>(command: string, arg?: unknown): Promise<T> {
      callCount += 1;
      return { command, arg } as T;
    },
    listen<T>(): Event<T> {
      listenCalls += 1;
      return emitter.event as Event<T>;
    },
  };

  interface SampleService {
    getApiKeyQuotas(providerId: string): Promise<{ command: string; arg: unknown }>;
    onDidChange: Event<string>;
    onDynamicProgress(id: string): Event<string>;
  }

  const proxy = ProxyChannel.toService<SampleService>(channel);

  // 同一代理实例上重复读取方法、动态事件与普通事件必须返回稳定引用，避免 React Hook 依赖抖动。
  assert.equal(proxy.getApiKeyQuotas, proxy.getApiKeyQuotas);
  assert.equal(proxy.onDynamicProgress, proxy.onDynamicProgress);
  assert.equal(proxy.onDidChange, proxy.onDidChange);
  assert.equal(typeof proxy.onDidChange, "function");
  // 仅探测事件属性存在性不得提前建立订阅。
  assert.equal(listenCalls, 0);

  const result = await proxy.getApiKeyQuotas("deepseek");
  assert.equal(callCount, 1);
  assert.deepEqual(result, { command: "getApiKeyQuotas", arg: ["deepseek"] });

  const receivedA: string[] = [];
  const receivedB: string[] = [];
  const subA = proxy.onDidChange((value) => receivedA.push(value));
  const subB = proxy.onDidChange((value) => receivedB.push(value));
  assert.equal(listenCalls, 2);
  emitter.fire("v1");
  subA.dispose();
  emitter.fire("v2");
  subB.dispose();
  assert.deepEqual(receivedA, ["v1"]);
  assert.deepEqual(receivedB, ["v1", "v2"]);
});

test("ChannelClient.requestEvent registers handlers lazily and supports resubscribe without leaks", async (t) => {
  const emitter = new Emitter<number>();
  const h = connect({
    onDidChange: emitter.event,
    async ping() {
      return "pong";
    },
  });
  t.after(() => h.dispose());

  // 裸读 channel.listen 但不添加监听者，不应在 ChannelClient.handlers 中残留孤儿条目。
  const event = h.channel.listen<number>("onDidChange");
  const handlers = (h.client as unknown as { handlers: Map<number, unknown> }).handlers;
  assert.equal(handlers.size, 0);

  const firstReceived: number[] = [];
  const sub1 = event((value) => firstReceived.push(value));
  assert.equal(handlers.size, 1);
  await h.service.ping();
  emitter.fire(1);
  await h.service.ping();
  assert.deepEqual(firstReceived, [1]);
  sub1.dispose();
  assert.equal(handlers.size, 0);

  // 取消全部监听后复用同一 Event 实例再次订阅，仍可正常接收后续事件。
  const secondReceived: number[] = [];
  const sub2 = event((value) => secondReceived.push(value));
  assert.equal(handlers.size, 1);
  await h.service.ping();
  emitter.fire(2);
  await h.service.ping();
  assert.deepEqual(secondReceived, [2]);
  sub2.dispose();
  assert.equal(handlers.size, 0);
});

test("ChannelClient.requestEvent drops deferred EventListen if unsubscribed before initialization", async (t) => {
  const emitter = new Emitter<string>();
  const h = connect({ onDidChange: emitter.event }, true);
  t.after(() => h.dispose());

  const event = h.channel.listen<string>("onDidChange");
  const handlers = (h.client as unknown as { handlers: Map<number, unknown> }).handlers;
  const received: string[] = [];
  const sub = event((value) => received.push(value));
  assert.equal(handlers.size, 1);
  sub.dispose();
  assert.equal(handlers.size, 0);

  h.server.ready();
  await new Promise((resolve) => setTimeout(resolve, 20));
  emitter.fire("late");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(received, []);
  assert.equal(handlers.size, 0);
});
