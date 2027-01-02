import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createProviderAccountRelaySource } from "./providerAccountRelaySource.js";
import type { ProviderAccounts } from "./providerAccounts.js";

test("desktop API relay preserves scoped 429s across all model protocols", async (t) => {
  let scope = "";
  const source = createProviderAccountRelaySource({} as ProviderAccounts, {
    canRoute: async () => true,
    send: async () =>
      new Response(null, {
        status: 429,
        headers: { "x-lcode-rate-limit-scope": scope, "retry-after": "437907" },
      }),
  });
  t.after(() => source.dispose());
  for (const protocol of [
    "openai-chat-completions",
    "openai-responses",
    "anthropic-messages",
  ] as const) {
    for (scope of ["KEY", "Model", "pOOl", "Shared", "PROVIDER", "REQUEST", "invalid"]) {
      const requestId = randomUUID();
      const { status, headers } = await source.service.open({
        requestId,
        channelId: "fixture",
        modelId: "fixture",
        protocol,
        apiKeyRelay: { endpointKey: "a".repeat(64) },
        headers: {},
        body: Buffer.from(JSON.stringify({ model: "fixture" })).toString("base64"),
      });
      assert.equal(status, 429);
      assert.equal(headers["retry-after"], "437907");
      assert.equal(
        headers["x-lcode-rate-limit-scope"],
        scope === "invalid" ? undefined : scope.toLowerCase(),
      );
      await source.service.cancel(requestId);
    }
  }
});
