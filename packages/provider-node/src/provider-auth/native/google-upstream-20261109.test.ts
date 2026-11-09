import assert from "node:assert/strict";
import test from "node:test";
import { googleToolSchema } from "./google-schema.js";
import { geminiRequest } from "./google-wire.js";

test("Code Assist drops blank enum and const values only at schema nodes", () => {
  const source = {
    type: "object",
    properties: {
      status: { allOf: [{ type: "string", enum: ["ok", "", " "] }] },
      blank: { const: "" },
      enum: { type: "string", description: "Preserved" },
    },
  };
  const before = structuredClone(source);
  const out = googleToolSchema(source);
  const properties = out.properties as Record<string, Record<string, unknown>>;
  assert.deepEqual(properties.status!.enum, ["ok"]);
  assert.equal(properties.blank!.enum, undefined);
  assert.equal(properties.enum!.description, "Preserved");
  assert.deepEqual(source, before);
});

test("Code Assist canonicalizes URL-safe and unpadded image bytes on the send copy", () => {
  const source = {
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "-_8" } },
        ],
      },
    ],
  };
  const before = structuredClone(source);
  const wire = JSON.stringify(geminiRequest(source));
  assert.ok(wire.includes('"data":"+/8="'));
  assert.deepEqual(source, before);
});
