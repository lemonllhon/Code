import assert from "node:assert/strict";
import test from "node:test";
import { account, fixture } from "./backport-test-support.js";

for (const channel of ["minimax-code", "minimax-code-global"]) {
  test(`${channel} Worker refresh keeps one physical model POST and original refusal`, async (t) => {
    const f = await fixture(t, channel, ({ path, headers }) => {
      if (path === "/oauth2/token")
        return {
          json: {
            access_token: "fixture-renewed",
            refresh_token: "fixture-next",
            expires_in: 3600,
          },
        };
      assert.equal(path, "/mavis/api/v1/llm/v1/messages");
      assert.equal(headers["accept-encoding"], "identity");
      return { status: 401, text: "fixture original refusal" };
    });
    const a = account({
      type: "oauth",
      access: "fixture",
      refresh: "fixture-refresh",
      expires: Date.now() + 3600000,
    });
    const origin =
      channel === "minimax-code" ? "https://agent.minimax.cn" : "https://agent.minimax.io";
    const result = await f.driver.fetch(
      new Request(origin + "/mavis/api/v1/llm/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "MiniMax-M3",
          max_tokens: 16,
          messages: [{ role: "user", content: "fixture" }],
        }),
      }),
      a.context,
    );
    assert.equal(result.status, 401);
    assert.equal(await result.text(), "fixture original refusal");
    assert.equal(f.calls.filter((call) => call.path === "/mavis/api/v1/llm/v1/messages").length, 1);
    assert.equal(f.calls.filter((call) => call.path === "/oauth2/token").length, 1);
    assert.equal(a.writes.length, 1);
    assert.equal(a.grant().access, "fixture-renewed");
  });
}
