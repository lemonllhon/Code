import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelErrorCode, ModelFailureReason } from "@lcode/contracts";
import { AiSdkModelAdapterError } from "./errors.js";
import { ProviderBusinessError } from "./model-execution.js";
import { recordGenerateTextDebug, recordStreamTextDebug } from "./runner-debug.js";
import { deleteModelIODebugRecords, writeModelIODebugRecord } from "./runner-debug-writer.js";
import { TerminalStreamChunkError } from "./runner-retry.js";
import type {
  AiSdkGenerateTextOptions,
  AiSdkStreamTextOptions,
  AiSdkStreamTextResult,
  ResolvedAiSdkModel,
} from "./runner-runtime.js";

for (const full of [false, true]) {
  test(`model-I/O resets old session files before append, including full retention=${full}`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-model-io-daily-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const old = new Date();
    old.setDate(old.getDate() - 1);
    for (const name of ["model-io-session.jsonl", "model-io-other.jsonl"]) {
      await writeFile(join(directory, name), "yesterday's record\n");
      await utimes(join(directory, name), old, old);
    }
    await writeFile(join(directory, "keep.json"), "config");
    await writeModelIODebugRecord(
      { sessionId: "session", request: { messages: [] } },
      directory,
      true,
      full,
    );
    const first = JSON.parse(
      (await readFile(join(directory, "model-io-session.jsonl"), "utf8")).trim(),
    );
    assert.equal(first.sessionId, "session");
    assert.deepEqual((await readdir(directory)).sort(), ["keep.json", "model-io-session.jsonl"]);
    await writeModelIODebugRecord(
      { sessionId: "session", request: { messages: [] } },
      directory,
      true,
      full,
    );
    assert.equal(
      (await readFile(join(directory, "model-io-session.jsonl"), "utf8")).trim().split("\n").length,
      2,
    );
  });
}

test("a running model-I/O session starts a new baseline on the next day", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-model-io-rollover-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = new Date();
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  await writeModelIODebugRecord(
    { sessionId: "session", requestId: "old", request: { messages: [] } },
    directory,
    true,
  );
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
  t.mock.timers.setTime(tomorrow.getTime());
  await writeModelIODebugRecord(
    { sessionId: "session", requestId: "new", request: { messages: [] } },
    directory,
    true,
  );
  const lines = (await readFile(join(directory, "model-io-session.jsonl"), "utf8"))
    .trim()
    .split("\n");
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]!).requestId, "new");
});

test("permanent deletion waits for already admitted asynchronous writes that create the directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-model-io-purge-order-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "new-directory");
  const write = writeModelIODebugRecord({ sessionId: "session", request: {} }, directory, true);
  const deletion = deleteModelIODebugRecords(["session"], [directory]);
  await Promise.all([write, deletion]);
  assert.deepEqual(await readdir(directory), []);
});

test("failed stream and generate model-I/O records retain sanitized error response headers and cause codes", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-model-io-failed-headers-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const businessError = new ProviderBusinessError({
    providerCode: "11133",
    providerId: "oauth:workbuddy-ai",
    providerKind: "openai-compatible",
    providerMessage: "Invalid request parameters",
    responseHeaders: {
      authorization: "Bearer fixture-secret-jwt",
      "request-id": "req-400-trace",
      "set-cookie": "sid=fixture-secret-cookie",
      "x-zcode-connection-id": "conn-account-02",
      "x-zcode-routing-reason": "selected",
      "x-zcode-routing-strategy": "priority",
    },
    responseStatus: 400,
    statusCode: 400,
  });
  const adapterError = new AiSdkModelAdapterError(
    ModelErrorCode.InvalidModelRequest,
    "Invalid request parameters",
    {
      cause: businessError,
      context: {
        providerCode: "11133",
        reason: ModelFailureReason.InvalidRequest,
        statusCode: 400,
      },
    },
  );
  const streamError = new TerminalStreamChunkError(adapterError);

  const resolved = {
    modelId: "deepseek-v4.1-flash",
    providerId: "oauth:workbuddy-ai",
  } as unknown as ResolvedAiSdkModel;

  await recordStreamTextDebug({
    attempt: 1,
    debugDir: directory,
    error: streamError,
    isDev: true,
    modelIoFullRetentionEnabled: true,
    normalizedToolCalls: [],
    options: { messages: [] } as unknown as AiSdkStreamTextOptions,
    recordModelIO: true,
    request: {
      messages: [{ role: "user", content: "ping" }],
      metadata: { sessionId: "stream-fail" },
    },
    requestId: "req-stream-1",
    resolved,
    result: {
      request: Promise.resolve({}),
      response: Promise.resolve({}),
    } as unknown as AiSdkStreamTextResult,
    startedAt: Date.now() - 25,
  });

  await recordGenerateTextDebug({
    attempt: 1,
    debugDir: directory,
    error: adapterError,
    isDev: true,
    modelIoFullRetentionEnabled: true,
    normalizedToolCalls: [],
    options: { messages: [] } as unknown as AiSdkGenerateTextOptions,
    recordModelIO: true,
    request: {
      messages: [{ role: "user", content: "ping" }],
      metadata: { sessionId: "gen-fail" },
    },
    requestId: "req-gen-1",
    resolved,
    result: undefined,
    startedAt: Date.now() - 15,
  });

  for (const sessionSegment of ["stream-fail", "gen-fail"]) {
    const raw = await readFile(join(directory, `model-io-${sessionSegment}.jsonl`), "utf8");
    assert.doesNotMatch(raw, /fixture-secret-jwt/);
    assert.doesNotMatch(raw, /fixture-secret-cookie/);
    const record = JSON.parse(raw.trim()) as {
      error?: Record<string, unknown>;
      response?: { headers?: Record<string, string> };
    };
    assert.equal(record.response?.headers?.["x-zcode-connection-id"], "conn-account-02");
    assert.equal(record.response?.headers?.["x-zcode-routing-strategy"], "priority");
    assert.equal(record.response?.headers?.["x-zcode-routing-reason"], "selected");
    assert.equal(record.response?.headers?.["request-id"], "req-400-trace");
    assert.equal(record.response?.headers?.authorization, "[redacted]");
    assert.equal(record.response?.headers?.["set-cookie"], "[redacted]");
    assert.equal(record.error?.code, "invalid_model_request");
    assert.equal(record.error?.statusCode, 400);
    assert.equal(record.error?.providerCode, "11133");
  }
});
