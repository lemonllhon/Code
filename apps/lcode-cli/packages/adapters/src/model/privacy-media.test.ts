import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import type { ModelMessageContentBlock } from "@lcode/contracts";
import { projectPrivacyMedia } from "./privacy-media.js";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import { collect, replayFixture, request, tokenPattern } from "./privacy-replay.fixture.js";

const blocks: ModelMessageContentBlock[] = [
  { type: "image", mediaType: "image/png", dataUrl: "fixture-private-image" },
  { type: "video", mediaType: "video/mp4", dataUrl: "fixture-private-video" },
  { type: "file", mediaType: "application/pdf", dataUrl: "fixture-private-pdf", text: "" },
  { type: "file", mediaType: "untrusted/fixture-private", uri: "file:///fixture-private" },
  { type: "resource_link", uri: "https://example.test/fixture-private", name: "fixture-private" },
];
for (const block of blocks)
  test(`strict media ${block.type} uses fixed guidance or rejects`, () => {
    const original = {
      ...request,
      messages: [{ role: "tool" as const, toolCallId: "call", content: [block] }],
    };
    assert.equal(projectPrivacyMedia(original, "allow"), original);
    assert.throws(() => projectPrivacyMedia(original, "block"), /Privacy media blocked/u);
    const guide = projectPrivacyMedia(original, "guide");
    assert.equal(guide.messages[0]!.toolCallId, "call");
    assert.ok(!JSON.stringify(guide).includes("fixture-private"));
    assert.equal(original.messages[0]!.content[0], block);
  });

test("media scanning is bounded and signature exemption is restricted to reasoning metadata", () => {
  for (const content of ["a".repeat(8_000_001), "%PDF-1.7", "A".repeat(1024), "ab".repeat(512)])
    assert.throws(
      () => projectPrivacyMedia({ ...request, messages: [{ role: "user", content }] }, "guide"),
      /Privacy media/u,
    );
  let input: unknown = "safe";
  for (let i = 0; i < 66; i++) input = { input };
  for (const value of [input, Array(40_001).fill("safe")])
    assert.throws(
      () =>
        projectPrivacyMedia(
          {
            ...request,
            messages: [
              {
                role: "assistant",
                content: "",
                toolCalls: [{ id: "c", name: "fixture", input: value }],
              },
            ],
          },
          "block",
        ),
      /budget/u,
    );
  const opaque: ModelMessageContentBlock = {
    type: "reasoning",
    text: "safe",
    providerOptions: { anthropic: { signature: "A".repeat(1024) } },
  };
  assert.equal(
    (
      projectPrivacyMedia(
        { ...request, messages: [{ role: "assistant", content: [opaque] }] },
        "block",
      ).messages[0]!.content as ModelMessageContentBlock[]
    )[0],
    opaque,
  );
});

test("media policy is isolated while default policy retains legacy encrypted scope", async (t) => {
  const f = await replayFixture(t);
  const policy = resolveProviderExecutionPolicy();
  const { media: _, ...legacy } = policy.privacy;
  assert.equal(
    f.owner.scopeKey(f.scope, "fixture-a", policy),
    createHash("sha256")
      .update(JSON.stringify([f.scope, "fixture-a", legacy]))
      .digest("hex"),
  );
  assert.notEqual(
    f.owner.scopeKey(f.scope, "fixture-a", policy),
    f.owner.scopeKey(
      f.scope,
      "fixture-a",
      resolveProviderExecutionPolicy({ privacy: { media: "block" } }),
    ),
  );
});

test("restoration handles long surrounding identifiers, multiple tokens and all stream cuts", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy);
  const raw = 'fixture "two" words';
  const token = engine.mask(`password='${raw}'`).match(tokenPattern)![0];
  const body = token.slice(2, -2);
  for (const [source, expected] of [
    [
      `${"x".repeat(300)} ${body};${"y".repeat(300)}`,
      `${"x".repeat(300)} ${raw};${"y".repeat(300)}`,
    ],
    [`${token}${token}`, `${raw}${raw}`],
    [`left${token}right`, `left${raw}right`],
    [`${token.toLowerCase()}right`, `${token.toLowerCase()}right`],
    [`{{ ${body.toUpperCase()} }}right`, `{{ ${body.toUpperCase()} }}right`],
    [`${"x".repeat(300)}${body}y`, `${"x".repeat(300)}${body}y`],
  ])
    for (let cut = 0; cut <= source!.length; cut++) {
      const restorer = new PrivacyTextRestorer(engine);
      assert.equal(
        restorer.push(source!.slice(0, cut)) +
          restorer.push(source!.slice(cut)) +
          restorer.finish(),
        expected,
        `cut ${cut}`,
      );
    }
});

test("field context cache cannot alias a previously sent JSON string", () => {
  const engine = new PrivacyEngine(resolveProviderExecutionPolicy().privacy);
  const raw = "fixture value";
  const alias = JSON.stringify(["password", raw]);
  assert.equal(engine.mask(alias), alias);
  assert.notEqual(engine.mask(raw, "password"), raw);
});

test("stream EOF, errors and cancellation cannot flush unfinished tool or cancelled text", async (t) => {
  const f = await replayFixture(t);
  f.reply.stream = async function* () {
    yield { type: "text_delta", text: "{{LCODE_" };
    throw new Error("fixture failure");
  };
  const seen: unknown[] = [];
  await assert.rejects(async () => {
    for await (const event of f.wrap().streamText(request)) seen.push(event);
  }, /fixture failure/u);
  assert.deepEqual(seen, []);
  const controller = new AbortController();
  f.reply.stream = async function* () {
    yield { type: "text_delta", text: "{{LCODE_" };
    controller.abort();
  };
  await assert.rejects(
    collect(f.wrap().streamText({ ...request, abortSignal: controller.signal })),
    /abort/iu,
  );
});
