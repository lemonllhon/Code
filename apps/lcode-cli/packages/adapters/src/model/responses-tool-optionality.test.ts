import assert from "node:assert/strict";
import test from "node:test";
import { generateText, streamText, type LanguageModel, type ModelMessage, type ToolSet } from "ai";
import {
  EvalWorkflowSnippetInputJsonSchema,
  EvalWorkflowSnippetInputSchema,
  ToolSearchInputJsonSchema,
  EditInputJsonSchema,
  type ModelToolContract,
} from "@lcode/contracts";
import { parseProviderConfig, type RegistryProviderConfig } from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { normalizeModelToolInput } from "./tool-input-normalization.js";
import { toAiSdkTools } from "./tool-transform.js";

const MODEL_ID = "fixture-model";
const TOOL_NAME = "fixture_lookup";
const CALL_ID = "call_fixture";
const TOOL_RESULT = { servers: [] };
const lookupSchema = {
  type: "object",
  properties: {
    query: { type: "string" },
    serverId: { type: "string", minLength: 1 },
  },
  additionalProperties: false,
};
const fixtures = [
  {
    name: "Edit legacy optional batch",
    schema: EditInputJsonSchema,
    input: { file_path: "/fixture/file", old_string: "a", new_string: "b" },
  },
  {
    name: "Edit additional replacements",
    schema: EditInputJsonSchema,
    input: {
      file_path: "/fixture/file",
      old_string: "a",
      new_string: "b",
      additional_edits: [{ old_string: "c", new_string: "d" }],
    },
  },
  {
    name: "ToolSearch optional limit",
    schema: ToolSearchInputJsonSchema,
    input: { query: "workflow" },
  },
  { name: "omitted required", schema: lookupSchema, input: { query: "fixture" } },
  {
    name: "explicit empty required",
    schema: EvalWorkflowSnippetInputJsonSchema,
    input: { code: "return 1;" },
  },
  {
    name: "required query and optional serverId",
    schema: { ...lookupSchema, required: ["query"] },
    input: { query: "fixture" },
  },
];

interface WireTool {
  type: string;
  name: string;
  strict?: boolean;
  parameters: ModelToolContract["inputSchema"];
}

interface WireRequest {
  tools: WireTool[];
  input: Array<{
    type?: string;
    role?: string;
    content?: unknown;
    call_id?: string;
    arguments?: string;
    output?: string;
  }>;
}

for (const streaming of [false, true]) {
  for (const fixture of fixtures) {
    test(`Responses ${streaming ? "stream" : "generate"} preserves ${fixture.name} across tool history`, async () => {
      const requests: WireRequest[] = [];
      const contract: ModelToolContract = { name: TOOL_NAME, inputSchema: fixture.schema };
      const original = structuredClone(contract);
      const execution = new AiSdkModelExecution(
        {},
        {
          transport: async (input, init) => {
            const request = new Request(input, init);
            assert.equal(new URL(request.url).pathname, "/v1/responses");
            const body = (await request.json()) as WireRequest;
            requests.push(body);
            if (body.input.some((item) => item.type === undefined)) {
              return Response.json(
                {
                  error: {
                    code: "3051",
                    message: "input: Value error, Input items of type None are not supported.",
                    param: "input",
                    type: "invalid_request_error",
                  },
                },
                { status: 400 },
              );
            }
            return fixtureResponse(streaming, requests.length === 1 ? fixture.input : undefined);
          },
        },
      );
      try {
        const resolved = execution
          .bindModel({
            providerId: "fixture-provider",
            modelId: MODEL_ID,
            providerConfig: parseProviderConfig({
              group: "standard-personal",
              api: { type: "openai-responses", baseUrl: "https://fixture.invalid/v1" },
              access: { type: "api-key", apiKey: "fixture-only" },
            }) as RegistryProviderConfig,
            supportsJsonSchemaOutput: false,
            optionSpecs: {
              reasoningLevel: { map: "{}" },
              maxOutputTokens: { map: "{}" },
            },
          })
          .resolveRequest({ options: { reasoningLevel: "medium", maxOutputTokens: 128 } });
        const tools = toAiSdkTools([contract], { providerKind: resolved.providerKind });
        assert.ok(tools);
        const messages: ModelMessage[] = [
          { role: "system", content: "Use the fixture lookup tool." },
          { role: "user", content: "Can you perform a lookup?" },
          { role: "assistant", content: "Yes, tell me what to look up." },
          { role: "user", content: "Look up the fixture." },
        ];
        const first = await requestModel(streaming, resolved.model, tools, messages);
        assert.equal(first.toolCalls.length, 1);
        const call = first.toolCalls[0]!;
        assert.equal(call.toolCallId, CALL_ID);
        assert.deepEqual(
          normalizeModelToolInput(call.input, {
            source: streaming ? "streamText" : "generateText",
            toolName: TOOL_NAME,
          }),
          { input: fixture.input },
        );
        const second = await requestModel(streaming, resolved.model, tools, [
          ...messages,
          ...first.response.messages,
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: CALL_ID,
                toolName: TOOL_NAME,
                output: { type: "json", value: TOOL_RESULT },
              },
            ],
          },
        ]);
        assert.equal(second.text, "done");
        assert.equal(requests.length, 2, "one request per model step, without automatic replay");
        for (const request of requests) {
          assert.deepEqual(
            request.input.filter((item) => item.type === "message"),
            [
              {
                type: "message",
                role: streaming ? "developer" : "system",
                content: "Use the fixture lookup tool.",
              },
              {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Can you perform a lookup?" }],
              },
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "Yes, tell me what to look up." }],
              },
              {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: "Look up the fixture." }],
              },
            ],
          );
          assert.equal(request.tools.length, 1);
          assert.equal(
            request.tools[0]!.strict,
            false,
            "Responses must explicitly opt out of strict",
          );
          assert.deepEqual(request.tools[0]!.parameters, original.inputSchema);
        }
        const history = requests[1]!.input;
        const priorCall = history.find((item) => item.type === "function_call");
        assert.equal(priorCall?.call_id, CALL_ID);
        assert.deepEqual(JSON.parse(priorCall!.arguments!), fixture.input);
        const result = history.find((item) => item.type === "function_call_output");
        assert.equal(result?.call_id, CALL_ID);
        assert.deepEqual(JSON.parse(result!.output!), TOOL_RESULT);
        assert.deepEqual(contract, original);
      } finally {
        await execution.disposeAndWait();
      }
    });
  }
}

test("workflow runtime validation continues rejecting wrong types and extra fields", () => {
  for (const input of [{ code: 1 }, { path: false }, { timeoutMs: "100" }, { extra: true }])
    assert.equal(EvalWorkflowSnippetInputSchema.safeParse(input).success, false);
});

async function requestModel(
  streaming: boolean,
  model: LanguageModel,
  tools: ToolSet,
  messages: ModelMessage[],
) {
  const options = {
    model,
    tools,
    messages,
    maxRetries: 0,
    allowSystemInMessages: true,
    providerOptions: { openai: { systemMessageMode: streaming ? "developer" : "system" } },
  };
  if (!streaming) return generateText(options);
  const result = streamText(options);
  for await (const part of result.fullStream) {
    if (part.type === "error") throw part.error;
  }
  return {
    text: await result.text,
    toolCalls: await result.toolCalls,
    response: await result.response,
  };
}

function fixtureResponse(streaming: boolean, input?: object): Response {
  const item = input
    ? {
        type: "function_call",
        id: "fc_fixture",
        call_id: CALL_ID,
        name: TOOL_NAME,
        arguments: JSON.stringify(input),
        status: "completed",
      }
    : {
        type: "message",
        id: "msg_fixture",
        role: "assistant",
        content: [{ type: "output_text", text: "done", annotations: [] }],
        status: "completed",
      };
  const response = {
    id: "resp_fixture",
    created_at: 1,
    model: MODEL_ID,
    status: "completed",
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  if (!streaming) return Response.json(response);
  const start = input
    ? { ...item, arguments: "", status: "in_progress" }
    : { ...item, content: [] };
  const delta = input
    ? { type: "response.function_call_arguments.delta", delta: JSON.stringify(input) }
    : { type: "response.output_text.delta", content_index: 0, delta: "done" };
  const events = [
    { type: "response.created", response: { ...response, output: [], status: "in_progress" } },
    { type: "response.output_item.added", output_index: 0, item: start },
    { ...delta, item_id: item.id, output_index: 0 },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}
