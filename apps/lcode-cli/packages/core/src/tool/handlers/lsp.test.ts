import assert from "node:assert/strict";
import test from "node:test";
import { CapabilityExposure } from "../capability-exposure.js";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "../executor/impl.js";
import { lspToolEntry } from "./lsp.js";
import { readToolExecutionTelemetry, toolExecutionLogFields } from "./tool-perf.js";
import { createToolRegistry } from "../registry.js";
import { registerBuiltInTools } from "./index.js";
import type { ToolExecutionContext } from "../types.js";

test("LSP batches only within one approved path, reuses duplicate positions and reports unsupported items", async () => {
  const calls: string[] = [];
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query({ operation, filePath }: { operation: string; filePath: string }) {
        assert.ok(filePath.endsWith("a.ts"));
        calls.push(operation);
        if (operation === "incomingCalls")
          throw Object.assign(new Error(), { code: "unsupported_operation" });
        return {
          status: "ok",
          operation,
          sourceHash: "a".repeat(64),
          hover: { text: "abc".repeat(2000) },
          omitted: 0,
          truncated: false,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const query = { operation: "hover", line: 1, character: 1 };
  const input = {
    ...query,
    file_path: "a.ts",
    compact: true,
    additional_queries: [query, { ...query, operation: "incomingCalls" }],
  };
  const result = await lspToolEntry.handler(input, context);
  assert.deepEqual(calls, ["hover", "incomingCalls"]);
  const rendered = lspToolEntry.formatModelContent!(result);
  assert.equal(typeof rendered, "string");
  const output = JSON.parse(String(rendered));
  assert.ok(output.hover.text.length <= 1024 && output.truncated);
  assert.equal(output.additionalResults[0].hover.text, output.hover.text);
  assert.equal(output.additionalResults[1].error, "unsupported_operation");
  calls.length = 0;
  const failed = { ...query, operation: "incomingCalls" };
  const repeat = await lspToolEntry.handler(
    { ...input, additional_queries: [failed, failed] },
    context,
  );
  assert.deepEqual(calls, ["hover", "incomingCalls"]);
  assert.equal(
    JSON.parse(String(lspToolEntry.formatModelContent!(repeat))).additionalResults.length,
    2,
  );
  for (const invalid of [[{ ...query, file_path: "b.ts" }], Array(8).fill(query)])
    await assert.rejects(async () =>
      lspToolEntry.handler({ ...input, additional_queries: invalid }, context),
    );
  assert.equal(calls.length, 2);
  const legacy = {
    ...context,
    lspPort: {
      async query() {
        return {
          operation: "hover" as const,
          status: "ok" as const,
          hover: { text: "legacy" },
          omitted: 0,
          truncated: false,
        };
      },
    },
  };
  await assert.rejects(async () => lspToolEntry.handler(input, legacy), /unavailable/);
  assert.ok(await lspToolEntry.handler({ ...query, file_path: "a.ts" }, legacy));
});

test("Rust partials advise same-member verification even when only a batch item is incomplete", () => {
  const partial = {
    operation: "impact",
    locations: [],
    status: "partial",
    reasons: ["rust_workspace_incomplete"],
    truncated: false,
    omitted: 0,
  };
  const primary = {
    operation: "hover",
    hover: null,
    status: "empty",
    truncated: false,
    omitted: 0,
  };
  for (const value of [partial, { ...primary, additionalResults: [partial] }]) {
    const output = String(lspToolEntry.formatModelContent!(value));
    const result = JSON.parse(output);
    assert.match(result.guidance, /Cargo/);
    assert.match(result.guidance, /do not fetch.*or ask.*approval/i);
    assert.match(result.guidance, /Grep.*Read.*same (?:project )?member/);
    assert.ok(output.length <= 16000 && Buffer.byteLength(output) <= 20480);
  }
  assert.match(JSON.parse(String(lspToolEntry.formatModelContent!(primary))).guidance, /Read/);

  const genericIncomplete = {
    operation: "findReferences",
    locations: [],
    status: "partial",
    reasons: ["workspace_incomplete"],
    truncated: false,
    omitted: 0,
  };
  for (const value of [genericIncomplete, { ...primary, additionalResults: [genericIncomplete] }]) {
    const output = String(lspToolEntry.formatModelContent!(value));
    const result = JSON.parse(output);
    assert.match(result.guidance, /incomplete/i);
    assert.match(result.guidance, /uncached external dependencies.*Maven/i);
    assert.match(result.guidance, /do not fetch dependencies or ask for download approval/i);
    assert.match(result.guidance, /Grep and Read/);
    assert.ok(output.length <= 16000 && Buffer.byteLength(output) <= 20480);
  }
});

test("diagnostics need no cursor, preserve the model budget and reject mismatched versions", async () => {
  const point = { line: 1, character: 1 };
  const diagnostics = Array.from({ length: 30 }, () => ({
    range: { start: point, end: point },
    severity: 1,
    message: "中文".repeat(250),
  }));
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query({ position }: { position: unknown }) {
        assert.deepEqual(position, { line: 0, character: 0 });
        return {
          operation: "diagnostics",
          status: "ok",
          version: 1,
          sourceHash: "a".repeat(64),
          diagnostics,
          truncated: false,
          omitted: 0,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const result = await lspToolEntry.handler(
    { operation: "diagnostics", file_path: "a.ts" },
    context,
  );
  const text = String(lspToolEntry.formatModelContent!(result));
  assert.ok(Buffer.byteLength(text) <= 20480);
  const out = JSON.parse(text);
  assert.equal(out.status, "partial");
  assert.equal(out.diagnostics.length + out.omitted, 30);
  assert.ok(out.diagnostics.length > 0);
  let index = 0;
  const query = { operation: "hover", line: 1, character: 1 };
  await assert.rejects(
    async () =>
      lspToolEntry.handler(
        { ...query, file_path: "a.ts", additional_queries: [{ ...query, line: 2 }] },
        {
          ...context,
          lspPort: {
            async query() {
              return {
                operation: "hover",
                status: "ok",
                hover: { text: "x" },
                sourceHash: String(++index).repeat(64),
                truncated: false,
                omitted: 0,
              };
            },
          },
        },
      ),
    /source_changed/,
  );
});

test("workspace telemetry counts attempted queries and omits denied files", async () => {
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    allowLspRead: async (path: string) => !path.endsWith("denied.ts"),
    lspPort: {
      async query() {
        return {
          operation: "diagnostics",
          version: 1,
          status: "empty",
          diagnostics: [],
          omitted: 0,
          truncated: false,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const run = async (files: string[]) =>
    readToolExecutionTelemetry(
      await lspToolEntry.handler(
        { operation: "workspaceDiagnostics", file_path: "a.ts", files },
        context,
      ),
    );
  const result = toolExecutionLogFields(await run(["a.ts", "b.ts", "denied.ts"]));
  assert.equal(result.lspQueryCount, 2);
  assert.equal(result.lspBatchMode, "sequential");
  assert.equal(await run(["denied.ts"]), undefined);
});

test("LSP registration follows the runtime capability and tool policy", () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry);
  assert.equal(registry.has("LSP"), false);
  registerBuiltInTools(registry, { includeLsp: true, allowedTools: ["LSP"] });
  assert.equal(registry.has("LSP"), true);
  registerBuiltInTools(registry, { allowedTools: ["LSP"] });
  assert.equal(registry.has("LSP"), false);
  const denied = createToolRegistry();
  registerBuiltInTools(denied, { includeLsp: true, disallowedTools: ["LSP"] });
  assert.equal(denied.has("LSP"), false);
});
test("LSP sends a zero based cursor and never grants Read evidence", async () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeLsp: true });
  const entry = registry.get("LSP")!;
  const state = new Map();
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    readFileState: state,
    abortSignal: new AbortController().signal,
    lspPort: {
      async query(request: { position: unknown }) {
        assert.deepEqual(request.position, { line: 1, character: 3 });
        return {
          status: "ok",
          operation: "hover",
          hover: { text: "User" },
          omitted: 0,
          truncated: false,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const result = await entry.handler(
    { operation: "hover", file_path: "a.ts", line: 2, character: 4 },
    context,
  );
  assert.match(JSON.stringify(result), /User/);
  assert.equal(state.size, 0);
  await assert.rejects(async () =>
    entry.handler({ operation: "hover", file_path: "a.ts", line: 0, character: 1 }, context),
  );
});

test("real executor enforces permission before LSP and preserves parseable Unicode in the model budget", async () => {
  const registry = createToolRegistry();
  registry.register(lspToolEntry);
  let attempts = 0;
  const executor = createToolExecutor({
    registry,
    sessionId: "test" as never,
    getWorkingDirectory: () => process.cwd(),
    permissionService: new PermissionService({ disallowedTools: new Set(["LSP"]) }),
    emitEvent: async () => {},
    lspPort: {
      async query() {
        attempts++;
        throw Error("unexpected call");
      },
    },
  });
  const denied = await executor.execute({
    id: "denied",
    name: "LSP",
    input: { file_path: "a.ts", operation: "hover", line: 1, character: 1 },
  });
  assert.equal(denied.success, false);
  assert.equal(attempts, 0);
  const long = lspToolEntry.formatModelContent!({
    operation: "hover",
    status: "ok",
    hover: { text: "中文😀".repeat(3900) },
    truncated: false,
    omitted: 0,
  });
  assert.ok(typeof long === "string");
  assert.ok(Buffer.byteLength(long) <= 20480);
  const parsed = JSON.parse(long);
  assert.equal(parsed.status, "partial");
  assert.ok(parsed.truncated);
  assert.ok(parsed.hover.text.isWellFormed());
});

test("both Explore branches describe only admitted LSP tools and grouped exposure keeps one entry", () => {
  for (const embeddedSearchEnabled of [true, false]) {
    const registry = createToolRegistry();
    const exposure = new CapabilityExposure(registry);
    for (const includeLsp of [true, true, false]) {
      registerBuiltInTools(registry, {
        includeLsp,
        includeAgent: true,
        includeToolSearch: true,
        embeddedSearchEnabled,
        silentDuplicateWarnings: true,
        agentProfiles: [
          {
            name: "lookup",
            source: "user",
            description: "Inspect types",
            tools: ["Read", "LSP"],
            systemPrompt: "Inspect",
          },
        ],
      });
      const snapshot = exposure.project(registry.toContracts(), "read", "grouped");
      assert.equal(snapshot.tools.filter((tool) => tool.name === "LSP").length, Number(includeLsp));
      assert.equal(snapshot.admit("LSP"), includeLsp ? undefined : "not_registered");
      const description = snapshot.tools.find((tool) => tool.name === "Agent")!.description;
      assert.equal(description.includes("LSP"), includeLsp);
    }
  }
});

test("LSP prefers queryBatch for additional_queries, deduplicates items, and attaches structured telemetry", async () => {
  let singleCalls = 0;
  let batchItemsCount = 0;
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query() {
        singleCalls += 1;
        throw new Error("should use queryBatch");
      },
      async queryBatch(
        request: { items: readonly { operation: string }[] },
        options?: {
          onMeta?: (meta: { serverId: string; reused: boolean; batchMode?: "shared-open" }) => void;
        },
      ) {
        batchItemsCount = request.items.length;
        options?.onMeta?.({ serverId: "typescript", reused: false, batchMode: "shared-open" });
        return request.items.map((item) =>
          item.operation === "incomingCalls"
            ? { ok: false as const, code: "unsupported_operation" }
            : {
                ok: true as const,
                result: {
                  operation: item.operation,
                  status: "ok" as const,
                  sourceHash: "b".repeat(64),
                  hover: { text: "const x: number" },
                  omitted: 0,
                  truncated: false,
                },
              },
        );
      },
    },
  } as unknown as ToolExecutionContext;

  const primary = { operation: "hover", line: 1, character: 1 };
  const result = await lspToolEntry.handler(
    {
      ...primary,
      file_path: "a.ts",
      additional_queries: [primary, { ...primary, operation: "incomingCalls" }],
    },
    context,
  );
  assert.equal(singleCalls, 0);
  assert.equal(batchItemsCount, 2, "duplicate query must be deduplicated before queryBatch");
  const perf = readToolExecutionTelemetry(result);
  assert.equal(perf?.backend, "lsp");
  assert.equal(perf?.detail?.kind, "lsp");
  if (perf?.detail?.kind === "lsp") {
    assert.deepEqual(perf.detail.lsp, {
      operation: "hover",
      queryCount: 3,
      serverId: "typescript",
      reused: false,
      status: "ok",
      batchMode: "shared-open",
    });
  }
  assert.deepEqual(toolExecutionLogFields(perf), {
    toolBackend: "lsp",
    lspOperation: "hover",
    lspQueryCount: 3,
    lspServerId: "typescript",
    lspReused: false,
    lspStatus: "ok",
    lspBatchMode: "shared-open",
  });
  // Telemetry property is non-enumerable and never leaks into JSON or model output
  assert.equal("perf" in JSON.parse(JSON.stringify(result)), false);
  const rendered = JSON.parse(String(lspToolEntry.formatModelContent!(result)));
  assert.equal(rendered.additionalResults.length, 2);
  assert.equal(rendered.additionalResults[0].hover.text, "const x: number");
  assert.equal(rendered.additionalResults[1].error, "unsupported_operation");
});

test("LSP forwards explicitCharacter for symbol_name disambiguation in single and batch queries", async () => {
  const seenSingle: Array<{ explicitCharacter?: boolean; character: number }> = [];
  const seenBatch: Array<Array<{ explicitCharacter?: boolean; character: number }>> = [];
  const singleContext = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query(req: { explicitCharacter?: boolean; position: { character: number } }) {
        seenSingle.push({
          explicitCharacter: req.explicitCharacter,
          character: req.position.character,
        });
        return {
          operation: "hover",
          status: "ok",
          hover: { text: "let nameX" },
          omitted: 0,
          truncated: false,
        };
      },
    },
  } as unknown as ToolExecutionContext;

  await lspToolEntry.handler(
    { operation: "hover", file_path: "a.ts", line: 2, symbol_name: "nameX" },
    singleContext,
  );
  await lspToolEntry.handler(
    { operation: "hover", file_path: "a.ts", line: 2, character: 1, symbol_name: "nameX" },
    singleContext,
  );
  assert.deepEqual(seenSingle, [
    { explicitCharacter: false, character: 0 },
    { explicitCharacter: true, character: 0 },
  ]);

  const batchContext = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query() {
        throw new Error("expected queryBatch");
      },
      async queryBatch(req: {
        items: readonly { explicitCharacter?: boolean; position: { character: number } }[];
      }) {
        seenBatch.push(
          req.items.map((item) => ({
            explicitCharacter: item.explicitCharacter,
            character: item.position.character,
          })),
        );
        return req.items.map(() => ({
          ok: true as const,
          result: {
            operation: "hover" as const,
            status: "ok" as const,
            sourceHash: "c".repeat(64),
            hover: { text: "let nameX" },
            omitted: 0,
            truncated: false,
          },
        }));
      },
    },
  } as unknown as ToolExecutionContext;

  await lspToolEntry.handler(
    {
      operation: "hover",
      file_path: "a.ts",
      line: 2,
      symbol_name: "nameX",
      additional_queries: [{ operation: "hover", line: 2, character: 1, symbol_name: "nameX" }],
    },
    batchContext,
  );
  assert.deepEqual(seenBatch, [
    [
      { explicitCharacter: false, character: 0 },
      { explicitCharacter: true, character: 0 },
    ],
  ]);
});

test("executor preserves Tailwind evidence on empty diagnostics without leaking the request", async () => {
  const registry = createToolRegistry();
  registry.register(lspToolEntry);
  const executor = createToolExecutor({
    registry,
    sessionId: "tailwind" as never,
    getMode: () => "yolo",
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getWorkingDirectory: () => process.cwd(),
    getWorkspaceRoot: () => process.cwd(),
    lspPort: {
      async query() {
        return {
          operation: "diagnostics",
          status: "partial",
          version: 1,
          diagnostics: [],
          reasons: ["workspace_incomplete"],
          truncated: false,
          omitted: 0,
        };
      },
    },
  });
  const result = await executor.execute({
    id: "static",
    name: "LSP",
    input: { operation: "diagnostics", file_path: "private.vue", query: "tailwind" },
  });
  assert.equal(result.success, true);
  const { guidance } = JSON.parse(String(result.modelContent));
  assert.equal(JSON.parse(String(result.modelContent)).evidence[0].level, "U");
  assert.match(guidance, /Tailwind.*runtime/);
  assert.doesNotMatch(guidance, /Maven|NuGet|No diagnostics returned/);
  assert.doesNotMatch(JSON.stringify(result.output), /private.vue|tailwind/i);
});

test("executor normalizes strict-decoding optional nulls, empty batch arrays, dummy diagnostics cursor, and sub-item compact", async () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeLsp: true });
  const executor = createToolExecutor({
    registry,
    sessionId: "lsp-null-norm" as never,
    getMode: () => "yolo",
    permissionService: new PermissionService(),
    emitEvent: async () => {},
    getWorkingDirectory: () => process.cwd(),
    getWorkspaceRoot: () => process.cwd(),
    lspPort: {
      async query(req) {
        return {
          operation: req.operation,
          status: "empty",
          ...(req.operation === "diagnostics"
            ? { version: 1, diagnostics: [] }
            : { locations: [] }),
          truncated: false,
          omitted: 0,
          sourceHash: "a".repeat(64),
        };
      },
      async queryBatch(req) {
        return req.items.map((item) => ({
          ok: true as const,
          result: {
            operation: item.operation,
            status: "empty" as const,
            locations: [],
            truncated: false,
            omitted: 0,
            sourceHash: "a".repeat(64),
          },
        }));
      },
    },
  });

  // 1. diagnostics with dummy line:1 and symbol_name:null + additional_queries:[]
  const diagRes = await executor.execute({
    id: "diag-null",
    name: "LSP",
    input: {
      operation: "diagnostics",
      file_path: "a.ts",
      line: 1,
      character: null,
      symbol_name: null,
      query: null,
      compact: true,
      additional_queries: [],
    },
  });
  assert.equal(diagRes.success, true, JSON.stringify(diagRes));

  // 2. additional_queries item carrying redundant compact:true and character:null
  const batchRes = await executor.execute({
    id: "batch-item-compact",
    name: "LSP",
    input: {
      operation: "findReferences",
      file_path: "a.ts",
      line: 10,
      symbol_name: "foo",
      compact: true,
      additional_queries: [
        {
          operation: "findReferences",
          line: 20,
          character: null,
          symbol_name: "bar",
          compact: true,
        },
      ],
    },
  });
  assert.equal(batchRes.success, true, JSON.stringify(batchRes));
});

test("link candidates never downgrade adjacent semantic results in a mixed batch", async () => {
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    abortSignal: new AbortController().signal,
    lspPort: {
      async query({ operation }: { operation: string }) {
        return {
          operation,
          status: "ok",
          sourceHash: "a".repeat(64),
          truncated: false,
          omitted: 0,
          ...(operation === "hover"
            ? { hover: { text: "type" } }
            : { locations: [{ file_path: "App.java", name: "users", kind: "link.http" }] }),
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const result = await lspToolEntry.handler(
    {
      file_path: "app.ts",
      operation: "workspaceSymbol",
      query: "link:http:/users",
      additional_queries: [{ operation: "hover", line: 1, character: 1 }],
    },
    context,
  );
  const output = JSON.parse(String(lspToolEntry.formatModelContent!(result)));
  assert.deepEqual(
    output.evidence.map((e: { level: string }) => e.level),
    ["D", "B"],
  );
  assert.match(output.guidance, /both endpoints/);
});
