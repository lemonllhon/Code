import assert from "node:assert/strict";
import test from "node:test";
import { Jimp, JimpMime } from "jimp";
import { createModelId, createModelProviderId, type ModelEvent, type ModelRequest, type ModelResult } from "@lcode/contracts";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { createModel } from "./model.js";
import { ModelPrivacyOwner } from "./privacy-owner.js";
import { withModelPrivacy } from "./privacy-model.js";
import { PrivacyEngine, PrivacyTextRestorer } from "./privacy-engine.js";
import {
  VISUAL_TOKEN_ALPHABET,
  formatVisualPlaceholder,
  resolveVisualPlaceholder,
} from "./privacy-lookalike.js";
import {
  countGifFrames,
  detectImageFormat,
  readImageDimensions,
  validateImageBytes,
} from "./privacy-image-guard.js";
import {
  clearPrivacyImageRedactionCaches,
  normalizeOcrWordAsTyped,
  redactImageDataUrl,
} from "./privacy-image-redactor.js";
import {
  parseTesseractTsv,
  setPrivacyImageOcrEngineForTest,
  type OcrLine,
  type PrivacyImageOcrEngine,
} from "./privacy-ocr-os.js";
import { projectPrivacyMediaAsync } from "./privacy-media.js";
import { collect, replayFixture, request } from "./privacy-replay.fixture.js";

function rgbaAt(bitmap: { width: number; data: Buffer | Uint8Array }, x: number, y: number) {
  const idx = (y * bitmap.width + x) * 4;
  return [bitmap.data[idx]!, bitmap.data[idx + 1]!, bitmap.data[idx + 2]!, bitmap.data[idx + 3]!] as const;
}

async function makeFixturePng(
  width: number,
  height: number,
  stripe?: { x0: number; y0: number; x1: number; y1: number; color: [number, number, number] },
): Promise<string> {
  const img = new Jimp({ width, height, color: 0xffffffff });
  if (stripe) {
    for (let y = stripe.y0; y < stripe.y1; y++) {
      for (let x = stripe.x0; x < stripe.x1; x++) {
        const idx = (y * width + x) * 4;
        img.bitmap.data[idx] = stripe.color[0];
        img.bitmap.data[idx + 1] = stripe.color[1];
        img.bitmap.data[idx + 2] = stripe.color[2];
        img.bitmap.data[idx + 3] = 0xff;
      }
    }
  }
  const buf = await img.getBuffer(JimpMime.png);
  return `data:image/png;base64,${buf.toString("base64")}`;
}

function makeFakePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeMinimalGif(frames: number): Buffer {
  const chunks: number[] = [
    // GIF89a, 2x2, no GCT
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x02, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00,
  ];
  for (let f = 0; f < frames; f++) {
    // Image descriptor (0x2C) + 9 bytes + LZW min code size 2 + empty sub-block 0x00
    chunks.push(0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0x00, 0x02, 0x00);
  }
  chunks.push(0x3b);
  return Buffer.from(chunks);
}

test("short visual tokens use 18-char disambiguated alphabet and restore exact, lookalike, and streamed cuts while rejecting collisions", () => {
  const policy = resolveProviderExecutionPolicy().privacy;
  const engine = new PrivacyEngine(policy, "a".repeat(64));
  const secret = "sk-proj-fixtureSecretAlpha9876543210";
  const token = engine.issueVisualToken(secret, "KEY");
  assert.equal(token.length, 18);
  assert.match(token, /^\{\{L_SEC_[a-z0-9]{8}\}\}$/u);
  const code = token.slice(8, 16);
  for (const ch of code) {
    assert.ok(VISUAL_TOKEN_ALPHABET.includes(ch), `unexpected visual token char ${ch}`);
    assert.ok(!"0189ilou".includes(ch), `ambiguous char ${ch} must not be emitted`);
  }
  assert.equal(engine.issueVisualToken(secret, "KEY"), token, "visual token is deterministic");
  assert.equal(engine.ownsPlaceholders(`Use ${token}`), true);

  // Uppercase rendering on black box + VLM lookalike misreads (prefix L->1, S->5, etc.)
  assert.equal(engine.restore(`Key: ${token.toUpperCase()}`), `Key: ${secret}`);
  const misreadCode = code
    .replace(/s/g, "5")
    .replace(/z/g, "2")
    .replace(/b/g, "8")
    .replace(/g/g, "9")
    .replace(/v/g, "u");
  const misreadToken = `{{1_5EC_${misreadCode.toUpperCase()}}}`;
  assert.equal(engine.restore(`Found ${misreadToken} in screenshot`), `Found ${secret} in screenshot`);
  assert.equal(engine.restore(`Found ${misreadToken}`, true), `Found ${secret}`);

  // All streaming chunk cuts for visual short tokens
  const sample = `prefix ${misreadToken} suffix ${token.slice(2, -2)}!`;
  const expected = `prefix ${secret} suffix ${secret}!`;
  for (let cut = 0; cut <= sample.length; cut++) {
    const restorer = new PrivacyTextRestorer(engine);
    assert.equal(
      restorer.push(sample.slice(0, cut)) + restorer.push(sample.slice(cut)) + restorer.finish(),
      expected,
      `stream cut ${cut}`,
    );
  }

  // Persistence round-trip
  const restoredEngine = PrivacyEngine.restore(policy, engine.snapshot());
  assert.equal(restoredEngine.restore(misreadToken, true), secret);
  assert.equal(restoredEngine.issueVisualToken(secret, "KEY"), token);

  // Collision refusal: two tokens differing only by lookalike characters (b vs 6) must NOT resolve for 8
  const colliding = new Map<string, string>([
    ["{{L_SEC_baaaaaaa}}", "secret-one"],
    ["{{L_SEC_6aaaaaaa}}", "secret-two"],
  ]);
  assert.equal(resolveVisualPlaceholder("L_SEC_baaaaaaa", colliding), "{{L_SEC_baaaaaaa}}");
  assert.equal(resolveVisualPlaceholder("L_SEC_8aaaaaaa", colliding), undefined);
  const colEngine = PrivacyEngine.restore(policy, {
    seed: "b".repeat(64),
    values: [...colliding.entries()],
    sent: [],
  });
  assert.equal(colEngine.restore("{{L_SEC_8aaaaaaa}}"), "{{L_SEC_8aaaaaaa}}");
  assert.throws(() => colEngine.restore("{{L_SEC_8aaaaaaa}}", true), /Unknown privacy placeholder/u);

  // Different kinds map to distinct 3-char visual codes
  assert.match(formatVisualPlaceholder("c".repeat(64), "EMAIL", "a@b.test"), /^\{\{L_EML_/u);
  assert.match(formatVisualPlaceholder("c".repeat(64), "PHONE", "+8613800138000"), /^\{\{L_PHN_/u);
});

test("pre-decode guards reject >64MP bombs, animated GIFs, invalid bytes, and WebP fail-closed", () => {
  const bomb = makeFakePngHeader(9000, 9000);
  assert.equal(detectImageFormat(bomb), "png");
  assert.deepEqual(readImageDimensions(bomb, "png"), { width: 9000, height: 9000 });
  const bombCheck = validateImageBytes(bomb);
  assert.equal(bombCheck.ok, false);
  assert.match(bombCheck.ok ? "" : bombCheck.reason, /64MP/u);

  const staticGif = makeMinimalGif(1);
  assert.equal(countGifFrames(staticGif), 1);
  assert.equal(validateImageBytes(staticGif).ok, true);

  const animatedGif = makeMinimalGif(2);
  assert.equal(countGifFrames(animatedGif), 2);
  const animCheck = validateImageBytes(animatedGif);
  assert.equal(animCheck.ok, false);
  assert.match(animCheck.ok ? "" : animCheck.reason, /animated/iu);

  const badBytes = Buffer.from("not-an-image-at-all");
  assert.equal(validateImageBytes(badBytes).ok, false);
});

test("OCR normalization folds dashes, full-width ASCII, and mixed homoglyphs without corrupting pure Cyrillic", () => {
  // Em-dash + Cyrillic 'а' (U+0430) inside Latin token
  assert.equal(
    normalizeOcrWordAsTyped("sk\u2014proj\u2014D\u04307aPr3f"),
    "sk-proj-Da7aPr3f",
  );
  // Full-width email punctuation
  assert.equal(
    normalizeOcrWordAsTyped("\uff41\uff44\uff4d\uff49\uff4e\uff20\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45\uff0e\uff43\uff4f\uff4d"),
    "admin@example.com",
  );
  // Pure Russian text remains untouched
  assert.equal(normalizeOcrWordAsTyped("привет"), "привет");
  // Tesseract TSV parser groups words by line
  const tsv = [
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
    "5\t1\t1\t1\t1\t1\t10\t20\t80\t18\t95\tOPENAI_API_KEY=sk-proj-fixture1234567890",
  ].join("\n");
  const lines = parseTesseractTsv(tsv);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]![0]!.text, "OPENAI_API_KEY=sk-proj-fixture1234567890");
});

test("pixel redaction paints tight black box and crisp white short token while preserving adjacent key name", async () => {
  clearPrivacyImageRedactionCaches();
  const dataUrl = await makeFixturePng(600, 120, {
    x0: 20,
    y0: 40,
    x1: 540,
    y1: 72,
    color: [0x00, 0x66, 0xff],
  });
  const secret = "sk-proj-fixtureSecretKey1234567890";
  const fullWord = `OPENAI_API_KEY=${secret}`;
  const mockOcr: PrivacyImageOcrEngine = {
    name: "Mock OCR",
    async read(): Promise<OcrLine[]> {
      return [
        [
          {
            text: fullWord,
            space: false,
            box: { x0: 20, y0: 40, x1: 540, y1: 72 },
          },
        ],
      ];
    },
  };
  const policy = resolveProviderExecutionPolicy({ privacy: { media: "redact" } }).privacy;
  const engine = new PrivacyEngine(policy, "d".repeat(64));
  let issued = "";
  const outcome = await redactImageDataUrl({
    dataUrl,
    mediaType: "image/png",
    policy,
    ocrEngine: mockOcr,
    issueToken: (v, k) => {
      issued = engine.issueVisualToken(v, k);
      return issued;
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.redactedCount, 1);
  assert.match(issued, /^\{\{L_SEC_[a-z0-9]{8}\}\}$/u);

  const outBuf = Buffer.from(outcome.dataUrl.split(",")[1]!, "base64");
  const decoded = await Jimp.read(outBuf);
  assert.equal(decoded.bitmap.width, 600);
  assert.equal(decoded.bitmap.height, 120);

  // Key-name prefix region ("OPENAI_API_KEY=") stays untouched sentinel blue (#0066ff)
  const prefixPixel = rgbaAt(decoded.bitmap, 35, 56);
  assert.deepEqual(prefixPixel, [0x00, 0x66, 0xff, 0xff]);

  // Margin remains pure white
  assert.deepEqual(rgbaAt(decoded.bitmap, 4, 4), [0xff, 0xff, 0xff, 0xff]);

  // Secret region must contain ONLY black box (#111111) and white label (#ffffff) pixels, with ZERO blue leaks!
  let blackCount = 0;
  let whiteCount = 0;
  let leakedBlueCount = 0;
  for (let y = 44; y <= 68; y++) {
    for (let x = 230; x <= 535; x++) {
      const [r, g, b] = rgbaAt(decoded.bitmap, x, y);
      if (r === 0x11 && g === 0x11 && b === 0x11) blackCount++;
      else if (r === 0xff && g === 0xff && b === 0xff) whiteCount++;
      else if (r === 0x00 && g === 0x66 && b === 0xff) leakedBlueCount++;
    }
  }
  assert.equal(leakedBlueCount, 0, "secret pixel region must have zero unredacted sentinel pixels");
  assert.ok(blackCount > 500, "secret region must be covered by solid black box");
  assert.ok(whiteCount > 100, "short visual token must be rendered in crisp white bitmap glyphs");
});

test("redactUnreadAction enforces block/guide/allow while custom block rules always abort", async () => {
  const animatedDataUrl = `data:image/gif;base64,${makeMinimalGif(2).toString("base64")}`;
  const req = {
    ...request,
    messages: [
      {
        role: "user" as const,
        content: [{ type: "image" as const, mediaType: "image/gif", dataUrl: animatedDataUrl }],
      },
    ],
  };

  const blockPolicy = resolveProviderExecutionPolicy({ privacy: { media: "redact" } }).privacy;
  await assert.rejects(
    projectPrivacyMediaAsync(req, blockPolicy, new PrivacyEngine(blockPolicy)),
    /Privacy media blocked/u,
  );

  const guidePolicy = resolveProviderExecutionPolicy({
    privacy: { media: "redact", redactUnreadAction: "guide" },
  }).privacy;
  const guided = await projectPrivacyMediaAsync(req, guidePolicy, new PrivacyEngine(guidePolicy));
  assert.equal(guided.unreadImages, 1);
  assert.equal(guided.redactedImages, 0);
  const guidedBlock = (guided.request.messages[0]!.content as Array<{ type: string; text?: string }>)[0]!;
  assert.equal(guidedBlock.type, "text");
  assert.match(guidedBlock.text ?? "", /Local OCR could not inspect/u);

  const allowPolicy = resolveProviderExecutionPolicy({
    privacy: { media: "redact", redactUnreadAction: "allow" },
  }).privacy;
  const allowed = await projectPrivacyMediaAsync(req, allowPolicy, new PrivacyEngine(allowPolicy));
  assert.equal(allowed.unreadImages, 1);
  assert.equal(allowed.request.messages[0]!.content[0], req.messages[0]!.content[0]);

  // Custom block rule inside OCR text must ALWAYS throw even when redactUnreadAction is "allow"
  const cleanPng = await makeFixturePng(320, 80);
  const blockRulePolicy = resolveProviderExecutionPolicy({
    privacy: {
      media: "redact",
      redactUnreadAction: "allow",
      rules: [{ id: "no-top-secret", pattern: "TOPSECRET-[0-9]{4}", action: "block" }],
    },
  }).privacy;
  await assert.rejects(
    projectPrivacyMediaAsync(
      {
        ...request,
        messages: [
          {
            role: "user",
            content: [{ type: "image", mediaType: "image/png", dataUrl: cleanPng }],
          },
        ],
      },
      blockRulePolicy,
      new PrivacyEngine(blockRulePolicy),
      {
        ocrEngine: {
          name: "Mock Block OCR",
          async read() {
            return [[{ text: "TOPSECRET-9001", space: false, box: { x0: 10, y0: 10, x1: 200, y1: 40 } }]];
          },
        },
      },
    ),
    /Privacy rule blocked the request/u,
  );
});

test("withModelPrivacy end-to-end redacts image, records observation, and restores lookalike token across replies and cold recovery", async (t) => {
  const secret = "sk-proj-e2eVisualRedactionSecret999999";
  const restoreOcr = setPrivacyImageOcrEngineForTest({
    name: "Mock E2E OCR",
    async read() {
      return [
        [
          {
            text: `API_KEY=${secret}`,
            space: false,
            box: { x0: 16, y0: 24, x1: 480, y1: 60 },
          },
        ],
      ];
    },
  });
  t.after(restoreOcr);

  const f = await replayFixture(t);
  const redactPolicy = resolveProviderExecutionPolicy({ privacy: { media: "redact" } });
  const pngUrl = await makeFixturePng(520, 96, {
    x0: 16,
    y0: 24,
    x1: 480,
    y1: 60,
    color: [0x22, 0x88, 0xee],
  });
  const imageRequest: ModelRequest = {
    ...request,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Check screenshot" },
          { type: "image", mediaType: "image/png", dataUrl: pngUrl },
        ],
      },
    ],
  };

  let sentDataUrl = "";
  let issuedVisualToken = "";
  const makeVisionModel = (
    owner: ModelPrivacyOwner,
    handlers: {
      generate?: (req: ModelRequest) => Promise<ModelResult>;
      stream?: (req: ModelRequest) => AsyncIterable<ModelEvent>;
    },
  ) =>
    withModelPrivacy(
      createModel({
        providerId: createModelProviderId("fixture-vision"),
        modelId: createModelId("fixture-vlm"),
        properties: {
          contextWindow: 200_000,
          inputFormat: {
            supportsText: true,
            supportsImage: true,
            supportsAudio: false,
            supportsVideo: false,
            supportsPdf: false,
          },
          outputFormat: { supportsText: true },
          supportsToolCall: true,
          supportsJsonSchemaOutput: false,
          supportsNativeWebSearch: false,
          supportsMidConversationSystem: true,
          requiresMfjsToolSchema: false,
        },
        optionSpecs: {
          maxOutputTokens: { max: 64, map: "{}" },
          reasoningLevel: { values: ["low"], map: "{}" },
        },
        executor: {
          generateText: async (req) =>
            handlers.generate
              ? handlers.generate(req)
              : { text: "ok", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1 } },
          streamText: async function* (req) {
            if (handlers.stream) {
              yield* handlers.stream(req);
            } else {
              yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1 } };
            }
          },
        },
      }),
      { owner, scope: () => f.scope, policy: () => redactPolicy },
    );

  const wrapped = makeVisionModel(f.owner, {
    generate: async (req) => {
      const imgBlock = (req.messages[0]!.content as Array<{ type: string; dataUrl?: string }>)[1]!;
      sentDataUrl = imgBlock.dataUrl ?? "";
      const scopeKey = f.owner.scopeKey(f.scope, "fixture-vision", redactPolicy);
      const eng = await f.owner.get(f.scope, scopeKey, redactPolicy);
      issuedVisualToken = eng.issueVisualToken(secret, "KEY");
      const misread = `{{1_5EC_${issuedVisualToken
        .slice(8, 16)
        .replace(/s/g, "5")
        .replace(/z/g, "2")
        .replace(/b/g, "8")
        .toUpperCase()}}}`;
      return {
        text: `Detected ${misread} in image`,
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 10 },
        toolCalls: [{ id: "tc-1", name: "rotateKey", input: { token: misread } }],
      };
    },
  });

  const result = await wrapped.generateText(imageRequest);
  assert.notEqual(sentDataUrl, pngUrl, "outbound image bytes must be redacted");
  assert.equal(result.text, `Detected ${secret} in image`);
  assert.deepEqual(result.toolCalls?.[0]?.input, { token: secret });
  const obs = (result.providerMetadata as { executionPolicy?: Record<string, unknown> })?.executionPolicy;
  assert.equal(obs?.redactedImages, 1);
  assert.equal(obs?.maskedValues, 1);
  assert.equal(obs?.ocrEngine, "Mock E2E OCR");

  // Streaming restore after cold restart recovery using a fresh ModelPrivacyOwner on the same store
  const coldOwner = new ModelPrivacyOwner(f.store, async () => f.cipher);
  const coldModel = makeVisionModel(coldOwner, {
    stream: async function* () {
      const chunked = `Streamed ${issuedVisualToken.toUpperCase()} ok`;
      for (let i = 0; i < chunked.length; i += 3) {
        yield { type: "text_delta", text: chunked.slice(i, i + 3) };
      }
      yield { type: "finish", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 5 } };
    },
  });
  const events = await collect(
    coldModel.streamText({ ...request, messages: [{ role: "user", content: "follow up" }] }),
  );
  const streamedText = events
    .filter((e): e is { type: "text_delta"; text: string } => e.type === "text_delta")
    .map((e) => e.text)
    .join("");
  assert.equal(streamedText, `Streamed ${secret} ok`);
});
