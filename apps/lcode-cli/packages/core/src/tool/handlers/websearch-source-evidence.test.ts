import assert from "node:assert/strict";
import test from "node:test";
import { buildWebSearchOutput } from "./websearch-results.js";

test("web sources preserve case-sensitive paths and reject non-web or credential-bearing references", () => {
  const result = {
    text: "",
    finishReason: "stop",
    usage: { serverToolUse: { webSearchRequests: 1 } },
    sources: [
      { sourceType: "url" as const, id: "1", url: "https://EXAMPLE.test:443/API?key=A" },
      { sourceType: "url" as const, id: "2", url: "https://example.test/API?key=A" },
      { sourceType: "url" as const, id: "3", url: "https://example.test/api?key=a" },
      { sourceType: "url" as const, id: "4", url: "javascript:alert(1)" },
      { sourceType: "url" as const, id: "5", url: "https://user:fixture@example.test/private" },
    ],
    toolResults: [
      {
        toolCallId: "fixture",
        toolName: "web_search",
        output: [{ url: "file:///fixture/private" }, { url: "https://other.test/source" }],
      },
    ],
  };
  const before = structuredClone(result);
  const output = buildWebSearchOutput({ query: "fixture query" }, result, Date.now());
  assert.deepEqual(
    output.sources.map((source) => source.url),
    [
      "https://example.test/API?key=A",
      "https://example.test/api?key=a",
      "https://other.test/source",
    ],
  );
  assert.deepEqual(
    output.results.map((source) => source.url),
    ["https://other.test/source"],
  );
  assert.equal(output.webSearchRequests, 1);
  assert.deepEqual(result, before);
});
