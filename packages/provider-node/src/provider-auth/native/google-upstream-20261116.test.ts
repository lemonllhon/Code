import assert from "node:assert/strict";
import test from "node:test";
import { googleToolSchema } from "./google-schema.js";

test("Google moves string array enum to items in a send copy", () => {
  const source = {
    type: "object",
    properties: { colors: { type: "array", enum: ["red", "blue"], items: { type: "string" } } },
  };
  const before = structuredClone(source);
  assert.deepEqual(googleToolSchema(source), {
    type: "object",
    properties: { colors: { type: "array", items: { type: "string", enum: ["red", "blue"] } } },
  });
  assert.deepEqual(source, before);
});

test("Google array enum cannot override item enum or type", () => {
  assert.deepEqual(
    googleToolSchema({ type: "array", enum: ["red"], items: { type: "string", enum: ["blue"] } }),
    { type: "array", items: { type: "string", enum: ["blue"] } },
  );
  assert.deepEqual(googleToolSchema({ type: "array", enum: ["red"], items: { type: "number" } }), {
    type: "array",
    items: { type: "number" },
  });
});
