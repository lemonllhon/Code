import { WEBSEARCH_PROVIDER_NATIVE_SPEC } from "@lcode/contracts";
import { toAiSdkMessages } from "./transform.js";
import assert from "node:assert/strict";
import test from "node:test";
import { cursorSearchRequest, cursorSearchSources } from "./cursor-native-search.js";

test("Cursor opts in only for a native search, passes the budget and rejects unsupported domain filters", () => {
  const native = {
    name: "web_search",
    description: "search",
    inputSchema: {},
    providerNative: { ...WEBSEARCH_PROVIDER_NATIVE_SPEC, args: { maxUses: 2 } },
  };
  assert.equal(cursorSearchRequest("oauth:cursor", []), undefined);
  assert.equal(cursorSearchRequest("other", [native]), undefined);
  assert.deepEqual(cursorSearchRequest("oauth:cursor", [native]), { max_uses: 2 });
  assert.throws(
    () =>
      cursorSearchRequest("oauth:cursor", [
        {
          ...native,
          providerNative: { ...native.providerNative, args: { allowedDomains: ["example.test"] } },
        },
      ]),
    /domain/i,
  );
});

test("Cursor sources include only actual HTTP links in a completed search card", () => {
  assert.deepEqual(
    cursorSearchSources({
      magpie_search: {
        hits: [
          { url: "https://example.test/", title: "example" },
          { url: "file:///x" },
          { url: "" },
        ],
      },
    }),
    [{ type: "source", sourceType: "url", url: "https://example.test/", title: "example" }],
  );
  assert.deepEqual(cursorSearchSources({ choices: [], usage: { magpie_searches: 2 } }), []);
});

test("Cursor pairs two parallel image tools by their ID and preserves the next user image", () => {
  const image = {
    type: "image" as const,
    mediaType: "image/png",
    dataUrl: "data:image/png;base64,AA==",
  };
  const messages = toAiSdkMessages(
    [
      ...["left", "right"].map((toolCallId) => ({
        role: "tool" as const,
        toolName: "read",
        toolCallId,
        content: [image],
      })),
      { role: "user", content: [image] },
    ],
    { providerKind: "openai-compatible", cursorToolImages: true },
  );
  assert.deepEqual(
    messages.map((m) => m.role),
    ["tool", "tool", "user", "user"],
  );
  assert.match(JSON.stringify(messages[0]), /The tool returned an image/);
  assert.match(JSON.stringify(messages[2]), /tool call left.*tool call right/);
  assert.doesNotMatch(JSON.stringify(messages[3]), /tool call/);
});
