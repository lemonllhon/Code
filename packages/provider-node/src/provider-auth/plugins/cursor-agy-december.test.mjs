import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.ts";

test("Cursor selects only Auto modes supplied by the account catalog and sends the selected parameter", async () => {
  const {
    _internal: { modelsOf, request },
  } = await loadPatchedVendor("cursor/index.mjs");
  const modes = ["balanced", "intelligence", "cost"];
  const catalog = [
    {
      name: "auto-smart",
      clientDisplayName: "Auto",
      parameterDefinitions: [
        {
          id: "optimize_for",
          parameterType: { enumParameter: { values: modes.map((value) => ({ value })) } },
        },
      ],
      variants: modes.map((value) => ({
        parameterValues: [{ id: "optimize_for", value }],
        legacySlug: "auto-smart",
        displayName: value,
        isDefaultNonMaxConfig: value === "balanced",
      })),
    },
  ];
  const raw = modelsOf(catalog, new Set(["auto-smart"]));
  for (const value of modes) {
    assert.ok(raw.some((entry) => entry.id === `auto-smart-${value}`));
    const result = request(raw, `auto-smart-${value}`, "", false);
    assert.equal(result.id, "auto-smart");
    assert.deepEqual(result.params, [{ id: "optimize_for", value }]);
  }
});

test("agy sends distinct bounded names and resolves each wire name to the original tool", async () => {
  const mod = await loadPatchedVendor("agy-cli/index.mjs", ["Proc"]);
  const names = ["a".repeat(130), "b" + "a".repeat(129), "short"];
  const proc = Object.create(mod.Proc.prototype);
  proc.tools = names.map((name) => ({ name, inputSchema: { type: "object" } }));
  const wire = names.map((name) => mod.agyToolName(name));
  assert.equal(new Set(wire).size, names.length);
  assert.equal(wire[2], "short");
  assert.ok(wire.every((name) => name.length <= 50));
  assert.deepEqual(
    wire.map((name) => proc.clientToolName(name)),
    names,
  );
});

test("agy matches pending tool results after compacting earlier messages only for the current call IDs", async () => {
  const { Proc } = await loadPatchedVendor("agy-cli/index.mjs", ["Proc"]);
  const proc = Object.create(Proc.prototype);
  const old = [
    { role: "user", content: "start" },
    { role: "assistant", content: "older response" },
    { role: "user", content: "second long prompt" },
    { role: "assistant", content: "another long response" },
  ];
  const call = {
    role: "assistant",
    content: [{ type: "tool_use", id: "real-id", name: "lookup", input: {} }],
  };
  const newest = { role: "user", content: "same follow-up" };
  proc.turn = {};
  proc.expectedMessages = [...old, newest, call];
  const compact = [old[0], { role: "user", content: "brief" }, newest, call];
  assert.equal(proc.matchesPendingTurnHistory(proc.turn, compact), true);
  assert.equal(
    proc.matchesPendingTurnHistory(proc.turn, [
      ...compact.slice(0, -1),
      { ...call, content: [{ ...call.content[0], id: "foreign-id" }] },
    ]),
    false,
  );
});

test("Gemini carries a user PDF as a typed ACP resource without issuing filesystem tools", async () => {
  const { renderTurnMessageParts, historyKey } = await loadPatchedVendor("agy-cli/index.mjs", [
    "renderTurnMessageParts",
    "historyKey",
  ]);
  const data = Buffer.from("%PDF-1.4\nfixture").toString("base64");
  const doc = { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  const message = { role: "user", content: [{ type: "text", text: "read" }, doc] };
  const [text, pdf] = renderTurnMessageParts(message);
  assert.equal(text.text, "read");
  assert.equal(pdf.type, "resource");
  assert.equal(pdf.resource.mimeType, "application/pdf");
  assert.equal(pdf.resource.blob, data);
  assert.match(pdf.resource.uri, /^urn:sha256:[a-f0-9]{64}$/);
  assert.ok(!historyKey([message]).includes(data));
});

test("Cursor retires a matching long Run before submitting its next batch, and recovers into a retained Run", async () => {
  const { NativeSessionPool, historyDigest } = await loadPatchedVendor(
    "cursor/native-session.mjs",
    ["historyDigest"],
  );
  const pool = new NativeSessionPool();
  const prefix = [{ role: "user", content: "search" }],
    chat = { model: "fixture", messages: prefix };
  const first = pool.prepare("fixture-account", chat, "fixture-session", []);
  const id = "call_cursor_abcdef_1_1";
  const batch = {
    prefixLength: 1,
    prefixDigest: historyDigest(prefix),
    clean: true,
    content: "",
    calls: [{ id, name: "lookup", args: "{}" }],
  };
  let retired = false;
  const owner = {
    ...first,
    segment: batch,
    state: "awaiting-results",
    limits: pool.limits,
    expiresAt: Date.now() + 494_000,
    encodeResult: (x) => x,
    fail: () => {
      retired = true;
    },
  };
  pool.handles.set(id, { owner, batch });
  const history = [
    ...prefix,
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id, type: "function", function: { name: "lookup", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: id, content: "ok" },
  ];
  const next = pool.prepare(
    "fixture-account",
    { ...chat, messages: history },
    "fixture-session",
    [],
  );
  assert.equal(retired, true);
  assert.equal(next.keptWhy, "retired");
  assert.equal(next.fallback, undefined);
  assert.equal(next.owner, undefined);
  assert.deepEqual(next.chat.messages, history);
});

test("Cursor completes one successful search, exposes its URL, and does not count failed or replayed completions", async () => {
  const { StepCalls, nativeFields } = await loadPatchedVendor("cursor/native-session.mjs");
  const {
    _internal: { pb },
  } = await loadPatchedVendor("cursor/index.mjs");
  const calls = new StepCalls(nativeFields);
  function update(id, status, ok) {
    const result = ok
      ? pb().bytes(
          1,
          pb().bytes(1, pb().str(1, "fixture result").str(2, "https://example.test/hit")),
        )
      : pb().bytes(2, pb().str(1, "failed"));
    const call = pb().bytes(1, pb().str(1, "fixture query").str(2, id)).bytes(2, result);
    return calls.update(
      status,
      nativeFields(pb().str(1, id).bytes(2, pb().bytes(18, call)).done()),
    );
  }
  update("first", 7, true);
  assert.equal(calls.takeSearches(), 0);
  update("first", 3, true);
  assert.equal(calls.takeSearches(), 1);
  assert.deepEqual(calls.takeSearch(), {
    query: "fixture query",
    hits: [{ title: "fixture result", url: "https://example.test/hit" }],
  });
  update("first", 3, true);
  update("second", 7, false);
  update("second", 3, false);
  assert.equal(calls.takeSearches(), 0);
  assert.equal(calls.takeSearch(), null);
});
