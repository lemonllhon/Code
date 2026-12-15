import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { FileSystemPort, LspBatchQueryItem } from "@lcode/contracts";
import { createRoutedLspTarget } from "./project-routing-lsp.js";

const file = { workspaceRoot: "/app", filePath: "example.ts" };
const position = { line: 0, character: 4 };
const explicit = {
  operation: "hover" as const,
  position,
  symbolName: "foo",
  explicitCharacter: true,
};
const symbol = {
  operation: "workspaceSymbol" as const,
  position: { line: 0, character: 0 },
  query: "Foo",
};
const optIn = { acceptPositionlessWorkspaceSymbol: true };
const caps = { version: 1, extensions: [".ts"], supportsBatch: true };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

test("Tailwind queries require explicit remote negotiation and never fall back to primary", async () => {
  for (const supportsTailwind of [false, true]) {
    let queries = 0;
    const target = createRoutedLspTarget({
      workspacePath: file.workspaceRoot,
      filesystem: {} as FileSystemPort,
      async invoke(_domain, method, args) {
        if (method === "capabilities") {
          assert.deepEqual(args, [{ negotiate: true, acceptTailwind: true }]);
          return supportsTailwind ? { ...caps, supportsTailwind } : caps;
        }
        queries++;
        assert.equal(method, "query");
        assert.equal((args[0] as { query: string }).query, "tailwind");
        return { operation: "hover", status: "empty", hover: null, truncated: false, omitted: 0 };
      },
    });
    const result = target.lsp.query({
      ...file,
      filePath: "App.vue",
      position,
      operation: "hover",
      query: "tailwind",
    });
    if (supportsTailwind) await result;
    else await assert.rejects(result, { code: "unsupported_operation" });
    assert.equal(queries, Number(supportsTailwind));
  }
});

test("late probes cannot restore batch or explicit columns after revocation", async () => {
  const old = Promise.withResolvers<typeof caps>();
  let attempts = 0;
  const target = createRoutedLspTarget({
    workspacePath: file.workspaceRoot,
    filesystem: {} as FileSystemPort,
    async invoke() {
      attempts++;
      if (attempts === 1) return { ...caps, supportsExplicitCharacter: true };
      if (attempts === 2) return old.promise;
      return { ...caps, extensions: [], supportsExplicitCharacter: true };
    },
  });
  const probe = () => target.probeLsp(new AbortController().signal);
  assert.ok(await probe());
  const pending = probe();
  assert.equal(await probe(), false);
  old.resolve(caps);
  assert.equal(await pending, false);
  assert.equal(target.supportsLspBatch, false);
  assert.equal(target.supportsExplicitCharacter, false);
});

test("legacy offset slicing preserves partial evidence without reasons", async () => {
  const target = createRoutedLspTarget({
    workspacePath: file.workspaceRoot,
    filesystem: {} as FileSystemPort,
    async invoke() {
      return {
        operation: "findReferences",
        status: "partial",
        locations: [],
        truncated: true,
        omitted: 4,
      };
    },
  });
  const result = await target.lsp.query({
    ...file,
    operation: "findReferences",
    position,
    offset: 2,
  });
  assert.equal(result.status, "partial");
});

function legacy(afterRead: string, { omitLastHash = false, advertiseColumn = false } = {}) {
  const calls: string[] = [];
  const requests: unknown[] = [];
  let text = "foo.foo";
  const filesystem = {
    async readBinaryFile({ path }: { path: string }) {
      calls.push("read");
      assert.equal(path, "/app/example.ts");
      const content = Buffer.from(text);
      text = afterRead;
      return { path, content, bytesRead: content.length, sizeBytes: content.length };
    },
  } as FileSystemPort;
  const target = createRoutedLspTarget({
    workspacePath: file.workspaceRoot,
    filesystem,
    async invoke(_port, method, args) {
      if (method === "capabilities") {
        if (args.length) throw new Error("strict v1");
        return advertiseColumn ? { ...caps, supportsExplicitCharacter: true } : caps;
      }
      calls.push(method);
      requests.push(args[0]);
      const request = args[0] as LspBatchQueryItem & {
        includeSourceHash?: true;
        items?: LspBatchQueryItem[];
      };
      const result = (item: LspBatchQueryItem, last: boolean) => {
        assert.ok(!("explicitCharacter" in item), "6.4.4 relay rejects explicitCharacter");
        return {
          operation: "hover",
          status: "ok",
          hover: { text: item.position.character === 4 ? "second" : "first" },
          truncated: false,
          omitted: 0,
          ...(request.includeSourceHash && !(last && omitLastHash)
            ? { sourceHash: hash(text) }
            : {}),
        };
      };
      return (
        request.items?.map((item, i, items) => ({
          ok: true,
          result: result(item, i === items.length - 1),
        })) ?? result(request, true)
      );
    },
  });
  return { target, calls, requests };
}

const first = { ...explicit, position: { line: 0, character: 0 } };
const ambiguous = { ...first, explicitCharacter: false };

for (const version of ["6.4.6", "current"]) {
  test(`6.4.4 relay to ${version}: single and batch send only verified coordinates for both foo matches`, async () => {
    const { target, calls, requests } = legacy("foo.foo", { advertiseColumn: version === "6.4.6" });
    assert.ok(await target.probeLsp(new AbortController().signal));
    assert.ok(target.supportsLspBatch);
    for (const [item, expected] of [
      [first, "first"],
      [explicit, "second"],
    ] as const) {
      const result = await target.lsp.query({ ...file, ...item });
      assert.equal(result.hover?.text, expected);
      assert.equal(result.sourceHash, undefined);
    }
    const batch = await target.lsp.queryBatch!({ ...file, items: [first, ambiguous, explicit] });
    assert.deepEqual(
      batch.map((item) => (item.ok ? item.result.hover?.text : item.code)),
      ["first", "invalid_position", "second"],
    );
    assert.deepEqual(calls, ["read", "query", "read", "query", "read", "queryBatch"]);
    const common = { filePath: file.filePath, includeSourceHash: true };
    const left = { operation: "hover", position: first.position };
    const right = { operation: "hover", position };
    assert.deepEqual(requests, [
      { ...common, ...left },
      { ...common, ...right },
      { ...common, items: [left, right] },
    ]);
    assert.equal(target.supportsExplicitCharacter, false);
  });
}

for (const method of ["query", "queryBatch"] as const) {
  test(`strict relay ${method} rejects ambiguous primary zero columns without dispatch`, async () => {
    const { target, calls } = legacy("foo.foo", { advertiseColumn: true });
    assert.ok(await target.probeLsp(new AbortController().signal));
    for (const item of [
      ambiguous,
      { operation: first.operation, position: first.position, symbolName: "foo" },
    ]) {
      await assert.rejects(
        method === "query"
          ? target.lsp.query({ ...file, ...item })
          : target.lsp.queryBatch!({ ...file, items: [item, explicit] }),
        { code: "invalid_position" },
      );
    }
    assert.deepEqual(calls, ["read", "read"]);
  });

  test(`6.4.4/5 ${method} binds explicit column five to the pre-read even when the source changes`, async () => {
    const { target, calls, requests } = legacy("foo.bar");
    assert.ok(await target.probeLsp(new AbortController().signal));
    const plain = { operation: "hover" as const, position: { line: 0, character: 0 } };
    await assert.rejects(
      method === "query"
        ? target.lsp.query({ ...file, ...explicit })
        : target.lsp.queryBatch!({ ...file, items: [plain, explicit] }),
      { code: "source_changed" },
    );
    assert.deepEqual(calls, ["read", method]);
    const wire = { operation: "hover", position };
    assert.deepEqual(requests, [
      {
        filePath: file.filePath,
        includeSourceHash: true,
        ...(method === "query" ? wire : { items: [plain, wire] }),
      },
    ]);
  });
}

test("legacy explicit batch checks each hash, shares one read and strips internal hashes", async () => {
  const batch = {
    ...file,
    items: [explicit, { ...explicit, position: { line: 0, character: 5 } }],
  };
  const missing = legacy("foo.foo", { omitLastHash: true });
  await assert.rejects(missing.target.lsp.queryBatch!(batch), { code: "source_changed" });
  const stable = legacy("foo.foo");
  const outcomes = await stable.target.lsp.queryBatch!(batch);
  assert.deepEqual(stable.calls, ["read", "queryBatch"]);
  for (const item of outcomes) {
    assert.ok(item.ok);
    assert.equal(item.result.hover?.text, "second");
    assert.equal("sourceHash" in item.result, false);
  }
  const single = await stable.target.lsp.query({ ...file, ...explicit, includeSourceHash: true });
  assert.equal(single.sourceHash, hash("foo.foo"));
  await assert.rejects(stable.target.lsp.query({ ...file, ...explicit, filePath: "../other.ts" }), {
    code: "permission_denied",
  });
  assert.deepEqual(stable.calls, ["read", "queryBatch", "read", "query"]);
});

test("workspaceSymbol opts in only on confirmed routes, including batch, and falls back through strict relays", async () => {
  let mode: "modern" | "relay" | "v1" = "modern";
  const probes: unknown[][] = [];
  const requests: unknown[] = [];
  const result = {
    operation: "workspaceSymbol",
    status: "ok",
    truncated: false,
    omitted: 0,
    locations: [{ file_path: "example.ts", name: "Foo" }],
  };
  const target = createRoutedLspTarget({
    workspacePath: file.workspaceRoot,
    filesystem: {} as FileSystemPort,
    async invoke(_port, method, args) {
      if (method === "capabilities") {
        probes.push(args);
        if (!args.length) return caps;
        if (
          mode === "v1" ||
          (mode === "relay" &&
            Object.hasOwn(args[0] as object, "acceptPositionlessWorkspaceSymbol"))
        )
          throw new Error("strict schema");
        return {
          ...caps,
          supportsExplicitCharacter: true,
          ...(mode === "modern" ? { supportsPositionlessWorkspaceSymbol: true } : {}),
        };
      }
      requests.push(args[0]);
      return method === "query" ? result : [{ ok: true, result }];
    },
  });
  const negotiate = { negotiate: true };
  const extended = { ...negotiate, ...optIn };
  for (mode of ["modern", "relay", "v1"] as const) {
    assert.ok(await target.probeLsp(new AbortController().signal));
    assert.deepEqual(
      probes.splice(0),
      mode === "modern"
        ? [[extended]]
        : mode === "relay"
          ? [[extended], [negotiate]]
          : [[extended], [negotiate], []],
    );
    assert.equal(target.supportsExplicitCharacter, mode !== "v1");
    assert.deepEqual(await target.lsp.query({ ...file, ...symbol }), result);
    assert.deepEqual(await target.lsp.queryBatch!({ ...file, items: [symbol] }), [
      { ok: true, result },
    ]);
    const common = { filePath: file.filePath, ...(mode === "modern" ? optIn : {}) };
    assert.deepEqual(requests.splice(0), [
      { ...common, ...symbol },
      { ...common, items: [symbol] },
    ]);
    if (mode !== "v1") {
      await target.lsp.query({ ...file, ...first });
      await target.lsp.queryBatch!({ ...file, items: [explicit] });
      assert.deepEqual(requests.splice(0), [
        { filePath: file.filePath, ...first },
        { filePath: file.filePath, items: [explicit] },
      ]);
    }
  }
});
