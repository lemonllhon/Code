import assert from "node:assert/strict";
import test from "node:test";
import { OpenAIAuthDriver } from "./openai.js";

test("device auth is an explicit Codex method and never a ChatGPT API method", async () => {
  const codex = new OpenAIAuthDriver("codex");
  const api = new OpenAIAuthDriver("chatgpt-api");
  try {
    assert.ok((await codex.methods()).some((m) => m.id === "device"));
    assert.equal(
      (await api.methods()).some((m) => m.id === "device"),
      false,
    );
    await assert.rejects(api.authorize("device", {}, new AbortController().signal), /Unknown/);
  } finally {
    await codex.dispose();
    await api.dispose();
  }
});

test("device auth polls pending then exchanges once and shares one completion", async () => {
  const calls: Request[] = [];
  const idToken = [
    "fixture",
    Buffer.from(
      JSON.stringify({
        sub: "fixture-user",
        email: "fixture@example.test",
        "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" },
      }),
    ).toString("base64url"),
    "fixture",
  ].join(".");
  let polls = 0;
  const driver = new OpenAIAuthDriver("codex", async (input, init) => {
    const req = new Request(input, init);
    calls.push(req);
    if (req.url.endsWith("/usercode"))
      return Response.json({
        device_auth_id: "fixture-device",
        user_code: "ABCD-EFGH",
        interval: "1",
      });
    if (req.url.endsWith("/deviceauth/token"))
      return ++polls === 1
        ? Response.json({}, { status: 403 })
        : Response.json({ authorization_code: "fixture-code", code_verifier: "fixture-verifier" });
    assert.equal(req.url, "https://auth.openai.com/oauth/token");
    const body = new URLSearchParams(await req.text());
    assert.equal(body.get("code"), "fixture-code");
    assert.equal(body.get("code_verifier"), "fixture-verifier");
    assert.equal(body.get("redirect_uri"), "https://auth.openai.com/deviceauth/callback");
    return Response.json({
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      id_token: idToken,
      expires_in: 3600,
    });
  });
  try {
    const challenge = await driver.authorize("device", {}, new AbortController().signal);
    assert.equal(challenge.url, "https://auth.openai.com/codex/device");
    assert.equal(challenge.instructions, "Enter code: ABCD-EFGH");
    const [a, b] = await Promise.all([challenge.complete(), challenge.complete()]);
    assert.equal(a, b);
    assert.equal(a.accountId, "fixture-account");
    assert.ok(a.identityKey);
    assert.equal(calls.filter((v) => v.url.endsWith("/oauth/token")).length, 1);
    assert.equal(polls, 2);
  } finally {
    await driver.dispose();
  }
});

test("cancellation rejects an already received late device token before exchange", async () => {
  const controller = new AbortController();
  let exchanges = 0;
  const driver = new OpenAIAuthDriver("codex", async (input) => {
    const url = String(input);
    if (url.endsWith("/usercode"))
      return Response.json({ device_auth_id: "fixture", user_code: "CODE", interval: 1 });
    if (url.endsWith("/deviceauth/token")) {
      controller.abort();
      return Response.json({
        authorization_code: "fixture-code",
        code_verifier: "fixture-verifier",
      });
    }
    exchanges++;
    return Response.json({ access_token: "fixture-late" });
  });
  try {
    const challenge = await driver.authorize("device", {}, controller.signal);
    await assert.rejects(challenge.complete(), { name: "AbortError" });
    assert.equal(exchanges, 0);
  } finally {
    await driver.dispose();
  }
});

test("device auth rejects incomplete user codes without exposing the private response", async () => {
  const driver = new OpenAIAuthDriver("codex", async () =>
    Response.json({ device_auth_id: "fixture-private" }),
  );
  try {
    await assert.rejects(
      driver.authorize("device", {}, new AbortController().signal),
      (e: Error) => /device code/i.test(e.message) && !e.message.includes("fixture-private"),
    );
  } finally {
    await driver.dispose();
  }
});
