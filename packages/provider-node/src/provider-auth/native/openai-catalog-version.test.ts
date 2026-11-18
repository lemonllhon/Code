import assert from "node:assert/strict";
import test from "node:test";
import { OpenAIAuthDriver } from "./openai.js";

test("Codex model catalog uses the reviewed client version consistently with request headers", async () => {
  const requests: Request[] = [];
  const driver = new OpenAIAuthDriver("codex", async (input, init) => {
    requests.push(new Request(input, init));
    return Response.json({
      models: [
        {
          slug: "fixture-new-model",
          display_name: "Fixture model",
          context_window: 200000,
          max_output_tokens: 16000,
        },
      ],
    });
  });
  try {
    const models = await driver.models({
      read: async () => ({ type: "oauth", access: "fixture", expires: Date.now() + 3600000 }),
      write: async () => assert.fail("catalog must not write credentials"),
    });
    assert.ok(models.some((model) => model.id === "fixture-new-model"));
    const request = requests[0]!;
    assert.equal(new URL(request.url).searchParams.get("client_version"), "0.169.1");
    assert.equal(request.headers.get("version"), "0.169.1");
    assert.equal(request.headers.get("user-agent"), "codex_cli_rs/0.169.1");
  } finally {
    await driver.dispose();
  }
});
