import assert from "node:assert/strict";
import test from "node:test";
import { objectToolSchema, prepareToolSchemas } from "./tool-schema.ts";

const git = {
  oneOf: [
    {
      type: "object",
      properties: { action: { const: "inspect" }, url: { type: "string" } },
      required: ["action", "url"],
    },
    {
      type: "object",
      properties: { action: { const: "bind" }, username: { type: "string" } },
      required: ["action", "username"],
    },
    {
      type: "object",
      properties: {
        action: { enum: ["fetch", "push", "ls-remote"] },
        refs: { type: "array", items: { type: "string" } },
      },
      required: ["action"],
    },
  ],
};

test("object tool projection preserves all discriminants, fields, original schema and is idempotent", () => {
  const original = structuredClone(git);
  const output = objectToolSchema(git);
  assert.equal(output.type, "object");
  assert.deepEqual(output.properties.action, {
    type: "string",
    enum: ["inspect", "bind", "fetch", "push", "ls-remote"],
  });
  assert.deepEqual(Object.keys(output.properties), ["action", "url", "username", "refs"]);
  assert.deepEqual(output.required, ["action"]);
  assert.deepEqual(objectToolSchema(output), output);
  assert.deepEqual(git, original);
});

test("all wire protocols preserve the five Git actions", () => {
  for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"]) {
    const fn =
      protocol === "anthropic-messages"
        ? { name: "Git", input_schema: git }
        : { name: "Git", parameters: git };
    const body = prepareToolSchemas(
      {
        tools: [
          protocol === "openai-chat-completions"
            ? { type: "function", function: fn }
            : { type: "function", ...fn },
        ],
      },
      protocol,
      { objectRoots: true },
    );
    const tool = body.tools[0];
    const entry = protocol === "openai-chat-completions" ? tool.function : tool;
    assert.deepEqual(
      entry[protocol === "anthropic-messages" ? "input_schema" : "parameters"],
      objectToolSchema(git),
    );
  }
});

test("unresolvable, cyclic and scalar roots fail explicitly instead of losing a branch", () => {
  for (const schema of [
    { const: "scalar" },
    { oneOf: [{ type: "object" }, { enum: ["scalar"] }] },
    { $ref: "#/missing" },
    { $ref: "#" },
    { oneOf: [{ type: "object" }, { type: "string" }] },
  ]) {
    assert.throws(() => objectToolSchema(schema), /schema|Schema/);
  }
});

test("WorkBuddy Flash projects only the exact LSP identifier once and leaves the contract intact", () => {
  const field = {
    type: "string",
    description: "New name.",
    pattern: "^[\\p{ID_Start}_$][\\p{ID_Continue}$]*$",
    maxLength: 128,
  };
  const original = { type: "object", properties: { new_name: field, other: field } };
  const snapshot = structuredClone(original);
  const flash = "deepseek-v4.1-flash";
  const target = { toolName: "LSP", modelId: "workbuddy/" + flash };
  for (const prefix of ["workbuddy/", "workbuddy-ai/"]) {
    for (const suffix of ["", "-sg"]) {
      const route = { ...target, modelId: prefix + flash + suffix };
      const projected = objectToolSchema(original, route);
      const name = projected.properties.new_name;
      assert.equal(name.pattern, undefined);
      assert.match(name.description, /^New name\. .*Unicode identifier/);
      assert.equal(name.maxLength, 128);
      assert.deepEqual(projected.properties.other, field);
      assert.deepEqual(objectToolSchema(projected, route), projected);
    }
  }
  for (const modelId of [flash, "other/" + flash, target.modelId + "-other", "workbuddy/other"]) {
    assert.deepEqual(objectToolSchema(original, { ...target, modelId }), snapshot);
  }
  assert.deepEqual(objectToolSchema(original, { ...target, toolName: "other" }), snapshot);
  for (const changed of [{ pattern: "^[a-z]+$" }, { type: "number" }]) {
    const other = { type: "object", properties: { new_name: { ...field, ...changed } } };
    assert.deepEqual(objectToolSchema(other, target), other);
  }
  assert.deepEqual(original, snapshot);
});
