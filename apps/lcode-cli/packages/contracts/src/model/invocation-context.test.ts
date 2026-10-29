import assert from "node:assert/strict";
import test from "node:test";
import {
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
  type ModelInvocationContext,
} from "./invocation-context.js";

test("lazy iterator factory, next, return and throw use the captured invocation rather than the consumer", async () => {
  const owner: ModelInvocationContext = { metadata: { owner: "source" } };
  const consumer: ModelInvocationContext = { metadata: { owner: "consumer" } };
  const seen: string[] = [];
  const observe = (stage: string) => {
    assert.equal(getCurrentModelInvocationContext(), owner);
    seen.push(stage);
  };
  const failure = new Error("fixture throw");
  const stream = runWithModelInvocationContext(owner, () => ({
    [Symbol.asyncIterator]() {
      observe("factory");
      return {
        async next(value?: unknown) {
          await Promise.resolve();
          observe(`next:${String(value)}`);
          return { done: false, value: "fixture" };
        },
        async return(value?: unknown) {
          observe(`return:${String(value)}`);
          return { done: true, value };
        },
        async throw(error?: unknown) {
          observe("throw");
          throw error;
        },
      };
    },
  }));
  assert.deepEqual(seen, [], "creating the wrapper must not create the source iterator early");
  const iterator = runWithModelInvocationContext(consumer, () => stream[Symbol.asyncIterator]());
  await runWithModelInvocationContext(consumer, () => iterator.next("input"));
  await assert.rejects(iterator.throw(failure), (error) => error === failure);
  assert.deepEqual(await iterator.return("closed"), { done: true, value: "closed" });
  assert.deepEqual(seen, ["factory", "next:input", "throw", "return:closed"]);
  assert.equal(getCurrentModelInvocationContext(), undefined);
});

test("concurrent lazy factories retain nested invocation owners and close under the same owner", async () => {
  const closed: string[] = [];
  function create(owner: string) {
    const outer = { metadata: { owner: `outer-${owner}` } };
    const inner = { metadata: { owner } };
    return runWithModelInvocationContext(outer, () =>
      runWithModelInvocationContext(inner, () => ({
        [Symbol.asyncIterator]() {
          assert.equal(getCurrentModelInvocationContext(), inner);
          return (async function* () {
            try {
              await Promise.resolve();
              assert.equal(getCurrentModelInvocationContext(), inner);
              yield owner;
            } finally {
              assert.equal(getCurrentModelInvocationContext(), inner);
              closed.push(owner);
            }
          })();
        },
      })),
    );
  }
  const streams = [create("first"), create("second")];
  await Promise.all(
    streams.map(async (stream, index) => {
      for await (const value of stream) {
        assert.equal(value, index === 0 ? "first" : "second");
        break;
      }
    }),
  );
  assert.deepEqual(closed.sort(), ["first", "second"]);
  assert.equal(getCurrentModelInvocationContext(), undefined);
});

test("factory failure preserves its identity and does not leak its invocation", () => {
  const owner = { metadata: { owner: "failing-source" } };
  const failure = new Error("fixture factory failure");
  const stream = runWithModelInvocationContext(owner, () => ({
    [Symbol.asyncIterator](): AsyncIterator<never> {
      assert.equal(getCurrentModelInvocationContext(), owner);
      throw failure;
    },
  }));
  assert.throws(
    () => stream[Symbol.asyncIterator](),
    (error) => error === failure,
  );
  assert.equal(getCurrentModelInvocationContext(), undefined);
});

test("plain results, promises and optional iterator cleanup retain the existing contract", async () => {
  const owner = { metadata: { owner: "fixture" } };
  const result = { fixture: true };
  const pending = Promise.resolve(result);
  assert.equal(
    runWithModelInvocationContext(owner, () => result),
    result,
  );
  assert.equal(
    runWithModelInvocationContext(owner, () => pending),
    pending,
  );
  const source: AsyncIterable<never> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  const iterator = runWithModelInvocationContext(owner, () => source)[Symbol.asyncIterator]();
  assert.deepEqual(await iterator.return!("closed"), { done: true, value: "closed" });
  const failure = new Error("fixture missing throw");
  await assert.rejects(iterator.throw!(failure), (error) => error === failure);
});
