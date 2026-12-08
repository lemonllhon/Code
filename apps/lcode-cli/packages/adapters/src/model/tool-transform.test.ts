import assert from "node:assert/strict";
import test from "node:test";
import {
  EvalWorkflowSnippetInputJsonSchema,
  EvalWorkflowSnippetInputSchema,
  ToolSearchInputJsonSchema,
  EditInputJsonSchema,
  EditInputSchema,
  AgentInputJsonSchema,
  GlobInputJsonSchema,
  ReadInputJsonSchema,
} from "@lcode/contracts";
import { toAiSdkTools } from "./tool-transform.js";

for (const providerKind of ["openai", "anthropic", "openai-compatible"] as const) {
  test(`${providerKind} adaptive Read remains optional and preserves explicit range controls`, async () => {
    const tools = toAiSdkTools([{ name: "Read", inputSchema: ReadInputJsonSchema }], {
      providerKind,
      modelId: "fixture",
    });
    const input = tools!.Read!.inputSchema;
    assert.ok("jsonSchema" in input);
    const schema = await input.jsonSchema;
    assert.deepEqual(schema.required, ["file_path"]);
    assert.ok(schema.properties?.focus_line && schema.properties?.read_mode);
    assert.ok(schema.properties?.offset && schema.properties?.limit);
    assert.equal(schema.additionalProperties, false);
  });
  test(`${providerKind} scoped search and investigation preserve optional structure`, async () => {
    const tools = toAiSdkTools(
      [
        { name: "Agent", inputSchema: AgentInputJsonSchema },
        { name: "Glob", inputSchema: GlobInputJsonSchema },
      ],
      { providerKind, modelId: "fixture" },
    );
    const agentInput = tools!.Agent!.inputSchema;
    const globInput = tools!.Glob!.inputSchema;
    assert.ok("jsonSchema" in agentInput && "jsonSchema" in globInput);
    const agent = await agentInput.jsonSchema;
    const glob = await globInput.jsonSchema;
    assert.deepEqual(agent.required, ["description", "prompt"]);
    const investigation = agent.properties?.investigation;
    assert.ok(investigation);
    assert.equal((investigation as { type: string }).type, "object");
    assert.deepEqual(glob.required, ["pattern"]);
    assert.ok(glob.properties?.offset && glob.properties?.limit);
  });
  test(`${providerKind} batch Edit keeps legacy required fields and the optional replacement array`, async () => {
    const original = structuredClone(EditInputJsonSchema);
    const tools = toAiSdkTools([{ name: "Edit", inputSchema: EditInputJsonSchema }], {
      providerKind,
      modelId: "fixture",
    });
    const input = tools!.Edit!.inputSchema;
    assert.ok("jsonSchema" in input);
    const schema = await input.jsonSchema;
    assert.deepEqual(schema.required, ["file_path", "old_string", "new_string"]);
    assert.equal(schema.additionalProperties, false);
    assert.equal((schema.properties?.additional_edits as any)?.type, "array");
    assert.equal(
      EditInputSchema.safeParse({ file_path: "/fixture", old_string: "a", new_string: "b" })
        .success,
      true,
    );
    assert.equal(
      EditInputSchema.safeParse({
        file_path: "/fixture",
        old_string: "a",
        new_string: "b",
        additional_edits: [{ old_string: "c", new_string: "d" }],
      }).success,
      true,
    );
    assert.deepEqual(EditInputJsonSchema, original);
  });
  test(`${providerKind} discovery schema preserves required query and optional limit`, async () => {
    const original = structuredClone(ToolSearchInputJsonSchema);
    const tools = toAiSdkTools([{ name: "ToolSearch", inputSchema: ToolSearchInputJsonSchema }], {
      providerKind,
      modelId: "fixture",
    });
    const inputSchema = tools!.ToolSearch!.inputSchema;
    assert.ok("jsonSchema" in inputSchema);
    const schema = await inputSchema.jsonSchema;
    assert.deepEqual(schema.required, ["query"]);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(Object.keys(schema.properties as object), ["query", "limit"]);
    const limit = schema.properties?.limit;
    assert.ok(limit && typeof limit === "object");
    assert.equal(limit.type, "integer");
    assert.equal(limit.minimum, 1);
    assert.equal(limit.maximum, undefined);
    assert.deepEqual(ToolSearchInputJsonSchema, original);
  });
}

test("invalid function roots fail locally with a terminal request error", () => {
  for (const inputSchema of [
    { type: "string" },
    { $ref: "#/missing" },
    { oneOf: [{ type: "object" }, { type: "null" }] },
  ])
    assert.throws(
      () => toAiSdkTools([{ name: "fixture", inputSchema }]),
      (error: unknown) => {
        const failure = error as { code: string; context: { retryable: boolean } };
        assert.equal(failure.code, "invalid_model_request");
        assert.equal(failure.context.retryable, false);
        return true;
      },
    );
});

for (const providerKind of ["openai", "anthropic", "openai-compatible", "custom"] as const) {
  for (const requiresMfjsToolSchema of [false, true]) {
    test(`${providerKind} snippet schema preserves omission (ref projection=${requiresMfjsToolSchema})`, async () => {
      const original = structuredClone(EvalWorkflowSnippetInputJsonSchema);
      const tools = toAiSdkTools(
        [{ name: "EvalWorkflowSnippet", inputSchema: EvalWorkflowSnippetInputJsonSchema }],
        { providerKind, modelId: "claude-fixture", requiresMfjsToolSchema },
      );
      const tool = tools!.EvalWorkflowSnippet!;
      assert.ok(
        "jsonSchema" in tool.inputSchema,
        "the transform must produce an eager JSON schema",
      );
      const schema = await tool.inputSchema.jsonSchema;
      assert.deepEqual(schema.required, []);
      assert.equal(schema.additionalProperties, false);
      assert.equal(tool.strict, providerKind === "openai" ? false : undefined);
      assert.deepEqual(Object.keys(schema.properties as object), ["code", "path", "timeoutMs"]);
      assert.deepEqual(EvalWorkflowSnippetInputJsonSchema, original);
      assert.equal(EvalWorkflowSnippetInputSchema.safeParse({ code: "return 1;" }).success, true);
      assert.equal(EvalWorkflowSnippetInputSchema.safeParse({ path: "snippet.ts" }).success, true);
    });
  }
}

test("Responses opt-out preserves Anthropic strict eligibility and other provider defaults", () => {
  const contract = {
    name: "fixture",
    strict: true,
    inputSchema: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
      additionalProperties: false,
    },
  };
  const original = structuredClone(contract);
  for (const [providerKind, modelId, expected] of [
    ["openai", "fixture", false],
    ["anthropic", "claude-fixture", true],
    ["anthropic", "gateway/claude-fixture", undefined],
    ["openai-compatible", "fixture", undefined],
    ["gateway", "fixture", undefined],
    ["custom", "fixture", undefined],
  ] as const) {
    const tools = toAiSdkTools([contract], { providerKind, modelId });
    assert.equal(tools!.fixture!.strict, expected, `${providerKind}/${modelId}`);
    assert.deepEqual(contract, original);
  }
});

test("provider-native tools retain their existing provider declaration", () => {
  const tools = toAiSdkTools(
    [
      {
        name: "WebSearch",
        inputSchema: { type: "object", properties: {} },
        providerNative: {
          kind: "provider_native",
          logicalName: "WebSearch",
          providerToolName: "web_search",
          fallback: "disabled",
        },
      },
    ],
    { providerKind: "anthropic", supportsNativeWebSearch: true },
  );
  assert.equal(tools!.WebSearch!.type, "provider");
  assert.equal(tools!.WebSearch!.strict, undefined);
});

test("toAiSdkTools sorts tool keys deterministically in ASCII order without mutating input", () => {
  const schema = { type: "object", properties: {} };
  const contractsA = [
    { name: "Write", inputSchema: schema },
    { name: "mcp__zeta__run", inputSchema: schema },
    { name: "Bash", inputSchema: schema },
    { name: "Read", inputSchema: schema },
    { name: "mcp__alpha__list", inputSchema: schema },
  ];
  const contractsB = [
    contractsA[4]!,
    contractsA[2]!,
    contractsA[0]!,
    contractsA[3]!,
    contractsA[1]!,
  ];
  const snapshotA = contractsA.map((c) => c.name);
  const toolsA = toAiSdkTools(contractsA, {
    providerKind: "openai-compatible",
    modelId: "fixture",
  });
  const toolsB = toAiSdkTools(contractsB, {
    providerKind: "openai-compatible",
    modelId: "fixture",
  });
  assert.deepEqual(Object.keys(toolsA!), [
    "Bash",
    "Read",
    "Write",
    "mcp__alpha__list",
    "mcp__zeta__run",
  ]);
  assert.deepEqual(Object.keys(toolsA!), Object.keys(toolsB!));
  assert.deepEqual(
    contractsA.map((c) => c.name),
    snapshotA,
  );
});
