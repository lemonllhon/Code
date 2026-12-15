import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { LspBatchItemOutcome, LspBatchQueryItem } from "@lcode/contracts";
import { encodeProjectNativeValue, resolveLspLineSymbolCharacter } from "@lcode/shared";
import { ProjectNativeServer } from "./project-native-server.js";

const first = { operation: "hover", position: { line: 0, character: 0 }, symbolName: "foo" };
const second = { ...first, position: { line: 0, character: 4 } };
const filePath = "example.ts";
const invalid = { ok: false, code: "invalid_position" };
const hover = (character: number) => ({
  operation: "hover" as const,
  status: "ok" as const,
  hover: { text: String(character) },
  truncated: false,
  omitted: 0,
});

function target(t: TestContext) {
  // 用生产消歧器解析目标行，以 hover 返回实际命中的列，不依赖外部语言服务。
  function resolve(item: LspBatchQueryItem): LspBatchItemOutcome {
    if (item.operation === "workspaceSymbol") {
      assert.equal("acceptPositionlessWorkspaceSymbol" in item, false);
      return { ok: true, result: item.query === "Only" ? onlyUnlocated : mixed };
    }
    const result = resolveLspLineSymbolCharacter(
      "foo.foo + bar",
      item.position.character,
      item.symbolName,
      item.explicitCharacter,
    );
    return result.ok
      ? { ok: true, result: hover(result.character) }
      : { ok: false, code: "invalid_position" };
  }

  function primary(item: LspBatchQueryItem) {
    const outcome = resolve(item);
    if (!outcome.ok) throw Object.assign(new Error(outcome.code), { code: outcome.code });
    return outcome;
  }

  const server = new ProjectNativeServer(undefined, async () => ({
    extensionsFor: () => [".ts"],
    invalidate() {},
    async close() {},
    async query(request) {
      return primary(request).result;
    },
    async queryBatch({ items }) {
      return [primary(items[0]!), ...items.slice(1).map(resolve)];
    },
  }));
  t.after(() => server.close());
  return (method: "capabilities" | "query" | "queryBatch", ...args: unknown[]) =>
    server.call({
      workspace: { workspacePath: process.cwd(), workspaceKey: "target" },
      request: {
        ownerId: "lsp-compat",
        callId: crypto.randomUUID(),
        routeToken: "verified",
        operation: { port: "lsp", method, args: args.map(encodeProjectNativeValue) },
      },
    });
}

test("Tailwind capability is opt-in on the target", async (t) => {
  const call = target(t);
  assert.deepEqual(await call("capabilities", { negotiate: true, acceptTailwind: true }), {
    version: 1,
    extensions: [".ts"],
    supportsBatch: true,
    supportsExplicitCharacter: true,
    supportsTailwind: true,
  });
});

test("strict v1 probe and 6.4.6 single query do not turn an omitted column into a first match", async (t) => {
  const call = target(t);
  assert.deepEqual(await call("capabilities"), {
    version: 1,
    extensions: [".ts"],
    supportsBatch: true,
  });
  assert.partialDeepStrictEqual(await call("query", { filePath, ...first }), {
    $nativeFailure: true,
    code: "invalid_position",
  });
  assert.deepEqual(await call("query", { filePath, ...second }), hover(4));
  assert.deepEqual(await call("query", { filePath, ...first, symbolName: "bar" }), hover(10));
});

test("6.4.6 batch rejects an ambiguous primary and isolates ambiguous additional items", async (t) => {
  const call = target(t);
  assert.partialDeepStrictEqual(await call("queryBatch", { filePath, items: [first, second] }), {
    $nativeFailure: true,
    code: "invalid_position",
  });
  assert.deepEqual(await call("queryBatch", { filePath, items: [second, first] }), [
    { ok: true, result: hover(4) },
    invalid,
  ]);
});

test("negotiated requests keep explicit first columns distinct from missing columns", async (t) => {
  const call = target(t);
  assert.deepEqual(await call("capabilities", { negotiate: true }), {
    version: 1,
    extensions: [".ts"],
    supportsBatch: true,
    supportsExplicitCharacter: true,
  });
  const explicit = { ...first, explicitCharacter: true };
  const omitted = { ...first, explicitCharacter: false };
  assert.deepEqual(await call("query", { filePath, ...explicit }), hover(0));
  assert.partialDeepStrictEqual(await call("query", { filePath, ...omitted }), {
    code: "invalid_position",
  });
  assert.deepEqual(await call("queryBatch", { filePath, items: [explicit, omitted, first] }), [
    { ok: true, result: hover(0) },
    invalid,
    invalid,
  ]);
});

const workspaceSymbol = { operation: "workspaceSymbol", position: first.position, query: "Foo" };
const located = {
  file_path: "a.ts",
  name: "Foo",
  range: { start: { line: 2, character: 3 }, end: { line: 2, character: 6 } },
};
const unlocated = { file_path: "b.ts", name: "FooBar" };
const mixed = {
  operation: "workspaceSymbol" as const,
  status: "ok" as const,
  locations: [unlocated, located],
  truncated: false,
  omitted: 0,
  sourceHash: "a".repeat(64),
};
const onlyUnlocated = {
  ...mixed,
  status: "partial" as const,
  locations: [unlocated],
  truncated: true,
  omitted: 2,
  reasons: ["workspace_incomplete" as const, "scope_filtered" as const],
};
const filtered = {
  ...mixed,
  status: "partial",
  locations: [located],
  truncated: true,
  omitted: 1,
  reasons: ["scope_filtered"],
};
const accept = { acceptPositionlessWorkspaceSymbol: true };

test("6.4.4 single receives only real ranges with accurate partial metadata, even with a hash", async (t) => {
  const call = target(t);
  assert.deepEqual(
    await call("query", { filePath, ...workspaceSymbol, includeSourceHash: true }),
    filtered,
  );
  assert.deepEqual(await call("query", { filePath, ...workspaceSymbol, query: "Only" }), {
    ...onlyUnlocated,
    locations: [],
    omitted: 3,
  });
});

test("6.4.4 batch keeps successes, failures, order and hashes when a workspace symbol has no range", async (t) => {
  const call = target(t);
  assert.deepEqual(
    await call("queryBatch", {
      filePath,
      includeSourceHash: true,
      items: [workspaceSymbol, first, second, { ...workspaceSymbol, query: "Only" }],
    }),
    [
      { ok: true, result: filtered },
      invalid,
      { ok: true, result: hover(4) },
      { ok: true, result: { ...onlyUnlocated, locations: [], omitted: 3 } },
    ],
  );
});

test("positionless workspace symbols require per-request opt-in, never owner probe state", async (t) => {
  const call = target(t);
  assert.deepEqual(await call("capabilities", { negotiate: true, ...accept }), {
    version: 1,
    extensions: [".ts"],
    supportsBatch: true,
    supportsExplicitCharacter: true,
    supportsPositionlessWorkspaceSymbol: true,
  });
  assert.deepEqual(await call("query", { filePath, ...workspaceSymbol, ...accept }), mixed);
  assert.deepEqual(await call("query", { filePath, ...workspaceSymbol }), filtered);
  await call("capabilities");
  assert.deepEqual(
    await call("queryBatch", { filePath, items: [second, workspaceSymbol], ...accept }),
    [
      { ok: true, result: hover(4) },
      { ok: true, result: mixed },
    ],
  );
  for (const payload of [
    { ...first, ...accept },
    { ...workspaceSymbol, acceptPositionlessWorkspaceSymbol: false },
    { ...workspaceSymbol, ...accept, unknown: true },
  ]) {
    await assert.rejects(call("query", { filePath, ...payload }));
  }
  await assert.rejects(call("queryBatch", { filePath, items: [first], ...accept }));
  await assert.rejects(call("capabilities", accept));
});
