import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import { collect, replayFixture, request, tokenPattern } from "./privacy-replay.fixture.js";

const policy = resolveProviderExecutionPolicy().privacy;

test("legacy cached prefixes are rechecked against enhanced rules without losing old mappings", () => {
  const engine = new PrivacyEngine(policy);
  const oldToken = engine.mask("password=fixture").match(tokenPattern)![0];
  for (const source of ['password="fixture alpha beta"', "cfut_" + "a".repeat(40)]) {
    const state = engine.snapshot();
    const digest = createHmac("sha256", Buffer.from(state.seed, "hex"))
      .update(source)
      .digest("hex");
    state.sent = [
      [digest, source.startsWith("password") ? source.replace("fixture", oldToken) : null],
    ];
    const cold = PrivacyEngine.restore(policy, state);
    const masked = cold.mask(source);
    assert.ok(!masked.includes(source.startsWith("password") ? "alpha beta" : source));
    assert.equal(cold.restore(masked), source);
    assert.equal(cold.restore(oldToken), "fixture");
    assert.equal(cold.mask(source), masked);
  }
});
for (const [source, value] of [
  ['password="fixture two words"', "fixture two words"],
  ['password="fixture.secret.value"', "fixture.secret.value"],
  ['{"private_key":"fixture-private-material"}', "fixture-private-material"],
  ["Authorization: Bearer fixture-bearer-material", "fixture-bearer-material"],
  ["redis://:fixture-password@cache.example.test", "fixture-password"],
  ["AWS_SECRET_ACCESS_KEY=fixture-aws-material", "fixture-aws-material"],
  ["passphrase='fixture exchange words'", "fixture exchange words"],
  ["cfut_" + "a".repeat(40), "cfut_" + "a".repeat(40)],
  ["X-Auth-Key: fixture-cloud-key", "fixture-cloud-key"],
  ["ACCOUNT_API_KEY=fixture-account-key", "fixture-account-key"],
  [
    "v1.0-" + "ab".repeat(12) + "-" + "cd".repeat(64),
    "v1.0-" + "ab".repeat(12) + "-" + "cd".repeat(64),
  ],
  [
    Buffer.from(
      JSON.stringify({ a: "fixture-account", t: "fixture-tunnel", s: "fixture-secret" }),
    ).toString("base64"),
    Buffer.from(
      JSON.stringify({ a: "fixture-account", t: "fixture-tunnel", s: "fixture-secret" }),
    ).toString("base64"),
  ],
])
  test(`complete secret ${source.slice(0, 30)}`, () => {
    const engine = new PrivacyEngine(policy);
    const masked = engine.mask(source);
    assert.ok(!masked.includes(value));
    assert.ok(engine.snapshot().values.some(([, stored]) => stored === value));
    assert.equal(engine.restore(masked), source);
  });

for (const source of [
  "password=\nnext_field=fixture-public",
  "token=process.env.API_TOKEN",
  "token=config.publicToken",
  'password="/tmp/fixture.txt"',
  "token=v1.2.3",
  "access_token = get_access_token_v2",
  "UI_PASSWORD= UI_ADDR=127.0.0.1:39117",
  "https://www.youtube.com/watch?v=fixtureVideo1",
  "https://www.bilibili.com/video/BV1fixture123/",
])
  test(`public reference ${source}`, () => {
    assert.equal(new PrivacyEngine(policy).mask(source), source);
  });

test("business keys survive arrays, cache, and JSON tool results without touching IDs", async (t) => {
  const f = await replayFixture(t);
  const raw = "fixtureOpaqueValue";
  const input = {
    api_key: raw,
    nested: { password: [raw, "fixture Second Value", "fixture.secret.value"] },
    max_tokens: 128,
  };
  const original = {
    options: request.options,
    messages: [
      { role: "user" as const, content: raw },
      { role: "assistant" as const, content: "", toolCalls: [{ id: raw, name: "fixture", input }] },
      { role: "tool" as const, toolCallId: raw, content: JSON.stringify({ access_key: raw }) },
    ],
  };
  await f.wrap().generateText(original);
  const sent = f.calls[0]!;
  assert.equal(sent.messages[0]!.content, raw);
  assert.equal(sent.messages[1]!.toolCalls![0]!.id, raw);
  assert.ok(!JSON.stringify(sent.messages[1]!.toolCalls![0]!.input).includes(raw));
  assert.ok(
    !JSON.stringify(sent.messages[1]!.toolCalls![0]!.input).includes("fixture.secret.value"),
  );
  assert.ok(!String(sent.messages[2]!.content).includes(raw));
  assert.deepEqual(original.messages[1]!.toolCalls![0]!.input, input);
});

test("known output variants restore at every split and preserve boundaries / foreign hashes", () => {
  const engine = new PrivacyEngine(policy);
  const raw = 'fixture "quoted" value';
  const token = engine.mask(`password='${raw}'`).match(tokenPattern)![0];
  const body = token.slice(2, -2);
  for (const variant of [token.toLowerCase(), body, `{${body}}`, `{{ ${body.toUpperCase()} }}`]) {
    const input = `before: ${variant}; after`;
    assert.equal(engine.restore(input), `before: ${raw}; after`);
    assert.equal(engine.restore(variant, true, true), JSON.stringify(raw).slice(1, -1));
    for (let cut = 0; cut <= input.length; cut++) {
      const restorer = new PrivacyTextRestorer(engine);
      assert.equal(
        restorer.push(input.slice(0, cut)) + restorer.push(input.slice(cut)) + restorer.finish(),
        `before: ${raw}; after`,
      );
    }
    assert.equal(engine.restore(`x${body}y`), `x${body}y`);
  }
  assert.throws(() => engine.restore("lcode_key_" + "a".repeat(32), true), /privacy placeholder/i);
  assert.throws(() => engine.restore("{{ lcode_key_broken }}", true), /privacy placeholder/i);
});

test("phone rules preserve non-phone IDs and detect explicit phone context", () => {
  const engine = new PrivacyEngine({ ...policy, phones: true });
  for (const text of ["order_id=13800000000", "abc13800000000xyz", "hash_13800000000"])
    assert.equal(engine.mask(text), text);
  assert.notEqual(engine.mask("phone=13800000000"), "phone=13800000000");
});

for (const mode of ["block", "guide"] as const)
  test(`media ${mode} is enforced before dispatch and preserves history`, async (t) => {
    const f = await replayFixture(t);
    const current = resolveProviderExecutionPolicy({ privacy: { media: mode } } as never);
    const model = f.wrap("fixture-a", f.owner, () => current);
    const source = {
      options: request.options,
      messages: [
        {
          role: "user" as const,
          content: [
            {
              type: "image" as const,
              mediaType: "image/png",
              dataUrl: "data:image/png;base64,FIXTURE_PRIVATE_BYTES",
            },
          ],
        },
      ],
    };
    if (mode === "block") {
      await assert.rejects(model.generateText(source), /privacy.*media/i);
      assert.equal(f.calls.length, 0);
    } else {
      await model.generateText(source);
      assert.ok(!JSON.stringify(f.calls[0]).includes("FIXTURE_PRIVATE_BYTES"));
      assert.match(JSON.stringify(f.calls[0]), /local|本地/i);
    }
    assert.match(source.messages[0]!.content[0]!.dataUrl, /FIXTURE_PRIVATE_BYTES/);
  });

test("strict media strips extracted file metadata and blocks encoded business values", async (t) => {
  const f = await replayFixture(t);
  const current = resolveProviderExecutionPolicy({ privacy: { media: "guide" } } as never);
  const model = f.wrap("fixture-a", f.owner, () => current);
  await model.generateText({
    options: request.options,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "file",
            mediaType: "application/pdf",
            text: "safe extracted text",
            dataUrl: "FIXTURE_BYTES",
            uri: "file:///private",
            name: "private.pdf",
          },
        ],
      },
    ],
  });
  assert.ok(!JSON.stringify(f.calls[0]).includes("private"));
  await assert.rejects(
    model.generateText({
      options: request.options,
      messages: [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "c",
              name: "fixture",
              input: { signature: "data:image/png;base64," + "A".repeat(1024) },
            },
          ],
        },
      ],
    }),
    /privacy.*(?:media|encoded)/i,
  );
  assert.equal(f.calls.length, 1);
});

test("plain stream EOF flushes incomplete ordinary suffix", async (t) => {
  const f = await replayFixture(t);
  f.reply.stream = async function* () {
    yield { type: "text_delta", text: "ordinary {" };
  };
  const events = await collect(f.wrap().streamText(request));
  assert.equal(
    events
      .filter((e) => e.type === "text_delta")
      .map((e) => e.text)
      .join(""),
    "ordinary {",
  );
});

test("structured tool JSON restores decoded values and block overrides allow", async (t) => {
  const f = await replayFixture(t);
  const raw = 'fixture "quoted" \\ password';
  f.reply.generate = async (sent) => ({
    text: "ok",
    finishReason: "tool-calls",
    usage: {},
    toolCalls: [
      {
        id: "c",
        name: "fixture",
        input: { value: String(sent.messages[0]!.content).match(tokenPattern)![0] },
      },
    ],
  });
  const result = await f.wrap().generateText({
    ...request,
    messages: [{ role: "tool", toolCallId: "c", content: JSON.stringify({ password: raw }) }],
  });
  assert.equal((result.toolCalls![0]!.input as { value: string }).value, raw);
  assert.throws(
    () =>
      new PrivacyEngine({
        ...policy,
        allow: ["fixture-block"],
        rules: [{ id: "block", pattern: "fixture-block", action: "block" }],
      }).mask("fixture-block"),
    /blocked/u,
  );
});

test("structured JSON cannot bypass whole-result block rules", async (t) => {
  const f = await replayFixture(t);
  const current = resolveProviderExecutionPolicy({
    privacy: { rules: [{ id: "block", pattern: "^.{1,100}$", action: "block" }] },
  });
  await assert.rejects(
    f
      .wrap("fixture-a", f.owner, () => current)
      .generateText({
        ...request,
        messages: [{ role: "tool", toolCallId: "c", content: '{"public":123}' }],
      }),
    /blocked/u,
  );
  assert.equal(f.calls.length, 0);
});
