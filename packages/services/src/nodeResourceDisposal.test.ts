import { Event, ProxyChannel, type IChannel } from "@lcode/rpc";
import assert from "node:assert/strict";
import test from "node:test";
import { ServiceCollection, ITerminalService, ILCodeTaskService } from "./index.js";
import {
  disposeServiceResources,
  disposeServiceResourcesAndWait,
  getPendingServiceDisposals,
  registerBorrowedServiceResources,
  registerHostApiNetworkTransportForDispose,
  registerManagedCuaHelperHostForDispose,
  registerServiceResourceDisposer,
  type HostApiNetworkTransport,
} from "./node.js";

test("an owned service uses the waiting hook only during waiting shutdown", async () => {
  const calls: string[] = [];
  const collection = () =>
    new ServiceCollection().register(ILCodeTaskService, {
      disposeAll: () => calls.push("sync"),
      disposeAllAndWait: async () => {
        calls.push("wait");
      },
    } as unknown as ILCodeTaskService);
  disposeServiceResources(collection());
  await disposeServiceResourcesAndWait(collection());
  assert.deepEqual(calls, ["sync", "wait"]);
});

test("waiting Host shutdown reports only outstanding local owners, even on reentry", async () => {
  const collection = new ServiceCollection();
  const helper = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const network = Promise.withResolvers<void>();
  let reentered: Promise<void> | undefined;
  let stops = 0;
  registerHostApiNetworkTransportForDispose(collection, {
    disposeAndWait: () => network.promise,
  } as HostApiNetworkTransport);
  registerServiceResourceDisposer(collection, () => {
    reentered = disposeServiceResourcesAndWait(collection);
  });
  registerManagedCuaHelperHostForDispose(collection, {
    stop: () => {
      stops++;
      started.resolve();
      return helper.promise;
    },
  });
  const closing = disposeServiceResourcesAndWait(collection);
  await started.promise;
  assert.equal(reentered, closing);
  const pending = () => getPendingServiceDisposals(collection);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    pending().map((step) => step.name),
    ["host-api-network", "computer-use-helper"],
  );
  assert.ok(pending().every((step) => step.elapsedMs >= 0));
  helper.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    pending().map((step) => step.name),
    ["host-api-network"],
  );
  network.resolve();
  await closing;
  assert.equal(stops, 1);
  assert.deepEqual(pending(), []);
});

test("actual Host resource disposal never probes borrowed proxies and still releases every local registration", async () => {
  const collection = new ServiceCollection();
  const rpcCalls: string[] = [];
  const channel: IChannel = {
    call: async (command) => {
      rpcCalls.push(command);
      throw new Error(`Non-contract RPC: ${command}`);
    },
    listen: () => Event.None,
  };
  const terminal = ProxyChannel.toService<ITerminalService>(channel);
  const task = ProxyChannel.toService<ILCodeTaskService>(channel);
  // 真实 RPC Proxy 对不存在的方法也返回函数，typeof 探测不能证明拥有释放权。
  assert.equal(typeof Reflect.get(terminal, "disposeAllAndWait"), "function");
  collection.register(ITerminalService, terminal).register(ILCodeTaskService, task);
  registerBorrowedServiceResources(collection, [terminal, task]);
  const released: string[] = [];
  registerServiceResourceDisposer(collection, () => {
    released.push("failed");
    throw new Error("fixture subscription failure");
  });
  registerServiceResourceDisposer(collection, () => {
    released.push("last");
  });
  const closing = disposeServiceResourcesAndWait(collection);
  assert.equal(disposeServiceResourcesAndWait(collection), closing);
  await assert.rejects(closing, AggregateError);
  assert.deepEqual(released, ["failed", "last"]);
  assert.deepEqual(rpcCalls, []);
});
