import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import type { LanguageConnection } from "./connection.js";
import { queryHierarchy } from "./hierarchy.js";

const span = (line: number, character = 3) => ({
  start: { line, character },
  end: { line, character: character + 1 },
});
const caps = {
  callHierarchyProvider: true,
  typeHierarchyProvider: {},
  referencesProvider: {},
  implementationProvider: true,
};

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-hierarchy-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const filePath = "target.ts";
  const file = join(root, filePath);
  await writeFile(file, "function target() {}\n".repeat(110));
  const uri = pathToFileURL(file).href;
  const position = { line: 1, character: 3 };
  const symbol = (line: number) => ({
    name: `item${line}`,
    uri,
    kind: 12,
    range: { start: { line, character: 0 }, end: { line, character: 12 } },
    selectionRange: span(line),
    detail: file,
    data: { internal: "opaque" },
  });
  const sent: { method: string; params: unknown }[] = [];
  const controller = new AbortController();
  const run = (
    operation: LspQuery["operation"],
    respond: (method: string) => unknown,
    capabilities: Record<string, unknown> = caps,
    basedpyright = false,
  ) => {
    sent.length = 0;
    const connection = {
      async request(method: string, params: unknown, signal: AbortSignal) {
        assert.equal(signal, controller.signal);
        sent.push({ method, params });
        return respond(method);
      },
    } as LanguageConnection;
    const request = { operation, position, filePath, workspaceRoot: root };
    return queryHierarchy(
      connection,
      capabilities,
      request,
      uri,
      root,
      controller.signal,
      basedpyright,
    );
  };
  const outside = { ...symbol(0), uri: new URL("../outside.ts", uri).href };
  return { uri, position, symbol, outside, sent, controller, run };
}

for (const [operation, family, relation] of [
  ["incomingCalls", "Call", "caller"],
  ["outgoingCalls", "Call", "callee"],
  ["supertypes", "Type", "supertype"],
  ["subtypes", "Type", "subtype"],
] as const) {
  test(`${operation} expands each scoped symbol once and returns only direct selections`, async (t) => {
    const { uri, position, symbol, outside, sent, run } = await setup(t);
    const prepared = symbol(1);
    const result = await run(operation, (method) => {
      if (method.startsWith("textDocument/")) return [outside, prepared, { ...prepared, data: 42 }];
      return [symbol(2), outside, prepared, symbol(2)].map((item) =>
        family === "Call"
          ? { [operation === "incomingCalls" ? "from" : "to"]: item, fromRanges: [span(3)] }
          : item,
      );
    });
    assert.deepEqual(sent, [
      {
        method: `textDocument/prepare${family}Hierarchy`,
        params: { textDocument: { uri }, position },
      },
      { method: `${family.toLowerCase()}Hierarchy/${operation}`, params: { item: prepared } },
    ]);
    assert.equal(result.status, "partial");
    assert.deepEqual(result.reasons, ["scope_filtered"]);
    assert.equal(result.truncated, false);
    assert.deepEqual(
      result.locations,
      [1, 2].map((line) => ({
        file_path: "target.ts",
        range: span(line + 1, 4),
        name: `item${line}`,
        relation,
      })),
    );
  });
}

test("impact includes the declaration and prefers implementations at duplicate start positions", async (t) => {
  const { uri, position, outside, sent, run } = await setup(t);
  const result = await run("impact", (method) =>
    method.endsWith("references")
      ? [outside, { uri, range: span(3) }, { uri, range: span(0) }]
      : [{ targetUri: uri, targetSelectionRange: { ...span(3), end: { line: 3, character: 8 } } }],
  );
  assert.deepEqual(sent, [
    {
      method: "textDocument/references",
      params: { textDocument: { uri }, position, context: { includeDeclaration: true } },
    },
    { method: "textDocument/implementation", params: { textDocument: { uri }, position } },
  ]);
  assert.deepEqual(
    result.locations?.map(({ range, relation }) => [range?.start.line, relation]),
    [
      [1, "reference"],
      [4, "implementation"],
    ],
  );
  assert.deepEqual(result.reasons, ["scope_filtered"]);
});

test("basedpyright impact excludes abstract declaration from implementation relation", async (t) => {
  const { uri, run } = await setup(t);
  const result = await run(
    "impact",
    (method) => {
      if (method === "textDocument/references")
        return [
          { uri, range: span(0) },
          { uri, range: span(3) },
        ];
      if (method === "textDocument/implementation")
        return [
          { uri, range: span(0) },
          { uri, range: span(3) },
        ];
      if (method === "textDocument/definition") return [{ uri, range: span(0) }];
      return null;
    },
    caps,
    true,
  );
  assert.deepEqual(
    result.locations?.map(({ range, relation }) => [range?.start.line, relation]),
    [
      [1, "reference"],
      [4, "implementation"],
    ],
  );
});

test("missing providers are explicit; empty responses are not capability failures", async (t) => {
  const { uri, run, sent } = await setup(t);
  for (const operation of ["incomingCalls", "subtypes", "impact"] as const) {
    await assert.rejects(
      run(operation, () => null, { referencesProvider: false }),
      {
        code: "unsupported_operation",
      },
    );
    assert.deepEqual(sent, []);
    assert.equal((await run(operation, () => null)).status, "empty");
  }
  const result = await run("impact", () => [{ uri, range: span(0) }], { referencesProvider: true });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.reasons, ["unsupported"]);
  assert.equal(result.locations?.[0]?.relation, "reference");
  assert.equal(sent.length, 1);
});

test("invalid prepare results, call wrappers and reference formats fail explicitly", async (t) => {
  const { run, symbol } = await setup(t);
  const malformed = { code: "malformed_response" };
  await assert.rejects(
    run("subtypes", () => symbol(1)),
    malformed,
  );
  await assert.rejects(
    run("supertypes", () => [{ ...symbol(1), selectionRange: span(-1) }]),
    malformed,
  );
  await assert.rejects(
    run("incomingCalls", () => [symbol(1)]),
    malformed,
  );
  await assert.rejects(
    run("impact", () => symbol(1)),
    malformed,
  );
});

test("cancellation after the first response prevents follow-up requests and stale results", async (t) => {
  for (const operation of ["impact", "outgoingCalls", "supertypes"] as const) {
    const { controller, run, sent, symbol } = await setup(t);
    await assert.rejects(
      run(operation, () => {
        controller.abort();
        return [symbol(1)];
      }),
      { name: "AbortError" },
    );
    assert.equal(sent.length, 1);
  }
});

test("prepare scan and distinct expansion budgets are independent", async (t) => {
  const { run, symbol, sent } = await setup(t);
  for (const entries of [
    Array(64).fill(symbol(1)),
    Array.from({ length: 9 }, (_, i) => symbol(i)),
  ]) {
    const duplicates = entries.length === 64;
    if (duplicates) Object.defineProperty(entries, 64, { get: () => assert.fail("prepare tail") });
    const result = await run("subtypes", (method) =>
      method.startsWith("textDocument/") ? entries : [symbol(2)],
    );
    assert.equal(sent.length, duplicates ? 2 : 9);
    assert.equal(result.locations?.length, 1);
    assert.deepEqual(result.reasons, ["request_limit"]);
    assert.equal(result.truncated, true);
  }
});

test("impact and multiple expansions share a single raw-result scan budget", async (t) => {
  const { run, symbol, sent } = await setup(t);
  for (const operation of ["subtypes", "impact"] as const) {
    let batches = 0;
    const result = await run(operation, (method) => {
      if (method.includes("prepare")) return [symbol(0), symbol(1), symbol(2)];
      if (++batches === 1) return Array(2047).fill(symbol(3));
      return [symbol(4), null];
    });
    assert.equal(sent.length, operation === "impact" ? 2 : 3);
    assert.equal(result.locations?.length, 2);
    assert.deepEqual(result.reasons, ["request_limit"]);
    assert.equal(result.truncated, true);
  }
});

test("names are bounded, paths are omitted and the serialized projection stays within 64 KiB", async (t) => {
  const { uri, run, symbol } = await setup(t);
  const names = [
    uri,
    String.raw`C:\private\api.ts`,
    "source (/private/api.ts)",
    "x".repeat(255) + "\u{1f30f}",
  ];
  const result = await run("subtypes", (method) =>
    method.includes("prepare") ? [symbol(0)] : names.map((name, i) => ({ ...symbol(i), name })),
  );
  assert.deepEqual(
    result.locations?.map((item) => item.name),
    [undefined, undefined, undefined, "x".repeat(255)],
  );
  const large = await run("supertypes", (method) =>
    method.includes("prepare")
      ? [symbol(0)]
      : Array.from({ length: 101 }, (_, i) => ({ ...symbol(i), name: "名".repeat(256) })),
  );
  assert.equal(large.status, "partial");
  assert.deepEqual(large.reasons, ["output_limit"]);
  assert.equal(large.omitted, 101 - large.locations!.length);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 64 * 1024);
});
