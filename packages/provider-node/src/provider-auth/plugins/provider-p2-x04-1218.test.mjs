import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";

test("X04 devin: dx_ stateless codec caps call IDs at 64 chars with zero disk writes and legacy dv_ support", async (t) => {
  const {
    _internal: { outID, inID, dxOf, forgetIDs },
  } = await loadPatchedVendor("devin/index.mjs");
  const dataHome = await mkdtemp(join(tmpdir(), "lcode-devin-id-test-"));
  const prevXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = dataHome;
  t.after(async () => {
    forgetIDs();
    if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = prevXdg;
    await rm(dataHome, { recursive: true, force: true });
  });

  // Safe short IDs stay unchanged unless they collide with reserved prefixes.
  assert.equal(outID("call_abc123"), "call_abc123");
  for (const reserved of ["dv_custom", "dx_custom", "dh_custom"]) {
    const encoded = outID(reserved);
    assert.notEqual(encoded, reserved);
    assert.equal(inID(encoded), reserved);
  }

  // Standard Devin hex-bearing IDs pack via dx_ into <= 64 safe characters.
  const samples = [
    "call_a1b2c3d4e5f60718#0123456789abcdef0123456789abcdef",
    "Bash:0#a65b6a5e4f3c2b1a0987654321fedcba",
    "read:12#deadbeefcafebabe0011223344556677",
  ];
  for (const raw of samples) {
    const encoded = outID(raw);
    assert.ok(encoded.length <= 64, `${raw} encoded to ${encoded.length} chars`);
    assert.match(encoded, /^[A-Za-z0-9_-]+$/u);
    assert.equal(inID(encoded), raw);
  }
  assert.ok(dxOf(samples[0]).startsWith("dx_"));

  // Extreme non-hex IDs fall back to in-memory dh_ without writing anything to disk.
  const extreme = "tool:" + "Z".repeat(90);
  const hashed = outID(extreme);
  assert.ok(hashed.startsWith("dh_"));
  assert.ok(hashed.length <= 64);
  assert.equal(inID(hashed), extreme);
  assert.deepEqual(await readdir(dataHome), []);

  // Legacy >64-char dv_ IDs from older sessions still decode cleanly.
  const legacyRaw = samples[0];
  const legacyDv = "dv_" + Buffer.from(legacyRaw).toString("base64url");
  assert.ok(legacyDv.length > 64);
  assert.equal(inID(legacyDv), legacyRaw);

  // Tampered or caller-owned non-canonical dx_ IDs are never mis-decoded.
  assert.equal(inID("dx_not_a_canonical_packet"), "dx_not_a_canonical_packet");
});

test("X04 factory: includes Droid 1.32.4 GPT-6.3 Astra and Fast Mode without shifting first 24 models", async () => {
  const {
    _internal: { MODELS },
  } = await loadPatchedVendor("factory/index.mjs");
  const astra = MODELS.find((m) => m.id === "gpt-6.3-astra");
  const astraFast = MODELS.find((m) => m.id === "gpt-6.3-astra-fast");
  assert.deepEqual(
    [astra?.name, astra?.upstream, astra?.context, astra?.output, astra?.rate],
    ["GPT-6.3 Astra", "openai", 1050000, 128000, 3.2],
  );
  assert.deepEqual(
    [astraFast?.name, astraFast?.upstream, astraFast?.context, astraFast?.output, astraFast?.rate],
    ["GPT-6.3 Astra Fast Mode", "openai", 1050000, 128000, 6.4],
  );
  const astraIndex = MODELS.findIndex((m) => m.id === "gpt-6.3-astra");
  const fastIndex = MODELS.findIndex((m) => m.id === "gpt-6.3-astra-fast");
  assert.ok(astraIndex >= 20 && fastIndex > astraIndex);
});

test("X04 agy-cli: hyphenated notice tags do not 400 and raw stderr VERIFY_REFUSAL wins over eligibility", async () => {
  const { inspectToolTurn } = await loadPatchedVendor("agy-cli/index.mjs", ["inspectToolTurn"]);
  const call = {
    block: { type: "tool_result", tool_use_id: "call_read", content: "done" },
    call: { id: "call_read", name: "Read" },
    result: { content: [{ type: "text", text: "done" }] },
  };
  const bodyFor = (content) => ({ messages: [{ role: "user", content }] });

  // Hyphenated longer tag names steer instead of throwing 400 as unclosed <channel>.
  const channelSteer = inspectToolTurn(
    [call],
    bodyFor([
      call.block,
      { type: "text", text: "<channel-notification>hello</channel-notification>" },
    ]),
  );
  assert.equal(channelSteer.userSteered, true);

  // Non-user notice wrapping <task-notification-summary> stays a notice instead of user steering.
  const summaryNotice = inspectToolTurn(
    [call],
    bodyFor([
      call.block,
      {
        type: "text",
        text: "[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\n<task-notification-summary>ok</task-notification-summary>",
      },
    ]),
  );
  assert.equal(summaryNotice.userSteered, false);
  assert.match(JSON.stringify(summaryNotice.results), /task-notification-summary/u);

  // Genuine unclosed protocol notice tag still refuses with 400.
  assert.throws(
    () =>
      inspectToolTurn(
        [call],
        bodyFor([call.block, { type: "text", text: "<channel>cut short without close" }]),
      ),
    /text beside a live tool_result/u,
  );

  // usage.mjs commandFailure prioritizes VERIFY_REFUSAL & ACCOUNT_DISABLED_REFUSAL in raw stderr/stdout.
  const { commandFailure } = await loadPatchedVendor("agy-cli/usage.mjs", ["commandFailure"]);
  const verifyErr = commandFailure(
    "Eligibility check failed",
    "Eligibility check failed.\nPlease verify your account in your browser to continue:\nhttps://accounts.google.com/verify?token=abc",
  );
  assert.equal(verifyErr.message, "agy_verification_required");
  assert.equal(verifyErr.kind, "account");

  const disabledErr = commandFailure(
    "Eligibility check failed",
    "PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.",
  );
  assert.equal(disabledErr.message, "agy_account_disabled");
  assert.equal(disabledErr.kind, "account");
});

test("X04 zcode and qoder: ZCode summarizes non-2xx HTML/JSON error bodies and Qoder aligns COSY_VERSION", async () => {
  const { replySays } = await loadPatchedVendor("zcode/index.mjs", ["replySays"]);
  assert.equal(
    replySays(
      undefined,
      "<html><style>body{color:red}</style><body><h1>502 Bad Gateway</h1><p>Try again soon</p></body></html>",
    ),
    "502 Bad Gateway Try again soon",
  );
  assert.equal(
    replySays({ error: { message: "Check-in temporarily unavailable" } }, ""),
    "Check-in temporarily unavailable",
  );
  const clipped = replySays(undefined, "x".repeat(250));
  assert.equal(clipped.length, 201);
  assert.ok(clipped.endsWith("…"));

  const { COSY_VERSION } = await loadPatchedVendor("qoder/index.mjs", ["COSY_VERSION"]);
  assert.equal(COSY_VERSION, "1.1.107-hotfix.5");
});
