import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename as fsRename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { WorkerStderrTail, redactWorkerDiagnosticText } from "./worker-stderr-tail.ts";
import { PluginSingleAttempt } from "./single-attempt.ts";
import { modelDetails } from "./model-details.mjs";
import { modelList } from "./compatibility.mjs";
import { discoverCatalog } from "./catalog-operation.mjs";
import { applyProviderCompatibility } from "./vendor-compatibility-patch.mjs";
import { ensureManagedAgy } from "./agy-cli-install.mjs";
import { loadPatchedVendor } from "./vendor-test-support.ts";

const VENDOR_DIR = resolve(import.meta.dirname, "../vendor");

async function loadPatchedVendorHelper(relPath, exportExpr) {
  const raw = await readFile(resolve(VENDOR_DIR, `${relPath}.source`), "utf8");
  const patched = applyProviderCompatibility(relPath, raw);
  const code = `${patched}\nexport const __test_exports = (${exportExpr});\n`;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  const mod = await import(dataUrl);
  return mod.__test_exports;
}

test("R08: WorkerStderrTail redacts secrets and host paths and caps exit diagnostics", () => {
  const tail = new WorkerStderrTail();
  tail.append(
    "Authorization: Bearer super_secret_token_987654321\n" +
      "token=abc1234567890 path=C:\\Users\\Alice\\AppData\\Local\\secret.json\n" +
      "posix=/home/alice/.config/keys/id_rsa key=sk-live1234567890abcdef\n" +
      "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sig12345678\n",
  );
  const summary = tail.summary();
  assert.doesNotMatch(summary, /super_secret_token|abc1234567890|Alice|alice|sk-live|eyJhbGci/u);
  assert.match(summary, /Authorization=\[REDACTED\]/u);
  assert.equal(
    redactWorkerDiagnosticText("err Bearer super_secret_token_987654321"),
    "err Bearer [REDACTED]",
  );
  assert.match(summary, /<local-path>/u);
  assert.match(summary, /\[REDACTED_JWT\]/u);

  assert.equal(tail.exitError("Worker stopped", 0).message, "Worker stopped");
  assert.match(tail.exitError("Worker stopped", 1).message, /^Worker stopped: /u);
  assert.equal(
    redactWorkerDiagnosticText("https://example.test/cb?code=secret999&x=1"),
    "https://example.test/cb?code=[REDACTED]&x=1",
  );
});

test("R08: PluginSingleAttempt preserves MiniMax model 403 and Qoder enterprise 429 while stripping markers", () => {
  const mmAttempt = new PluginSingleAttempt("minimax-code");
  mmAttempt.claim("POST", "/v1/messages");
  mmAttempt.observe(429, new Headers({ "retry-after": "60" }));
  const mmOut = mmAttempt.preserve(
    new Response(JSON.stringify({ error: { message: "model unpaid" } }), {
      status: 403,
      headers: { "content-type": "application/json", "x-lcode-minimax-model-refusal": "true" },
    }),
  );
  assert.equal(mmOut.status, 403);
  assert.equal(mmOut.headers.get("x-lcode-minimax-model-refusal"), null);

  const qoderAttempt = new PluginSingleAttempt("qoder");
  qoderAttempt.claim("POST", "/algo/api/v2/service/pro/sse/agent_chat_generation");
  qoderAttempt.observe(403, new Headers());
  const qoderOut = qoderAttempt.preserve(
    new Response(JSON.stringify({ error: { message: "usage limit reached" } }), {
      status: 429,
      headers: { "content-type": "application/json", "x-lcode-qoder-allowance": "exhausted" },
    }),
  );
  assert.equal(qoderOut.status, 429);
  assert.equal(qoderOut.headers.get("x-lcode-qoder-allowance"), null);
});

test("R08: modelDetails forwards maxContext and discoverCatalog forwards refresh:true on modelCatalog", async () => {
  const details = modelDetails({ maxContext: 1_000_000, capabilities: { reasoning: true } });
  assert.equal(details.maxContextWindow, 1_000_000);

  const listed = modelList(
    { api: "https://example.test/v1", npm: "@ai-sdk/anthropic" },
    {
      "DeepSeek-Flash": {
        name: "DeepSeek-Flash",
        limit: { context: 400_000, output: 16_384 },
        maxContext: 1_000_000,
      },
    },
  );
  assert.equal(listed[0]?.contextWindow, 400_000);
  assert.equal(listed[0]?.maxContextWindow, 1_000_000);

  let receivedRefresh;
  const result = await discoverCatalog({
    hooks: {
      provider: {
        models: async (_provider, opts) => {
          receivedRefresh = opts.refresh;
          return {
            m1: {
              name: "Model 1",
              limit: { context: 200_000, output: 8_192 },
              maxContext: 512_000,
            },
          };
        },
      },
    },
    provider: { api: "https://example.test/v1", npm: "@ai-sdk/openai-compatible", models: {} },
    scope: { controller: new AbortController() },
    channel: "minimax-code",
    currentGrant: async () => ({ type: "oauth", access: "tok" }),
    check: () => {},
    operation: "modelCatalog",
  });
  assert.equal(receivedRefresh, true);
  assert.equal(result.value.models[0]?.maxContextWindow, 512_000);
});

test("R09: Qoder single-buffer encodeBody, byok_enterprise org models, 101400 quota, and Windows .cmd runtime spec", async () => {
  const q = await loadPatchedVendorHelper(
    "qoder/index.mjs",
    "{ encodeBody, decodeBody, modelInfos, modelConfig, failure, runtimeSpawnSpec, SITES }",
  );

  for (const sample of [
    "",
    "a",
    "ab",
    "abc",
    "abcd",
    "你好世界🚀Qoder",
    JSON.stringify({ payload: "x".repeat(65_536) }),
  ]) {
    const encoded = q.encodeBody(sample);
    assert.equal(q.decodeBody(encoded), sample);
  }

  const listing = {
    app: [],
    chat: [],
    byok_enterprise: [
      {
        key: "ent-claude",
        display_name: "Enterprise Claude",
        source: "organization",
        enterprise_model_id: 9001,
        enable: true,
        is_free: true,
        max_input_tokens: 200_000,
      },
      {
        key: "ignored-non-org",
        source: "personal",
        enable: true,
      },
    ],
  };
  const intlModels = q.modelInfos(listing, q.SITES.qoder);
  assert.equal(intlModels.length, 1);
  assert.equal(intlModels[0].key, "ent-claude");
  assert.equal(intlModels[0].free, false);
  const cfg = q.modelConfig(intlModels[0], false);
  assert.equal(cfg.enterprise_model_id, 9001);
  assert.equal(cfg.source, "organization");
  assert.equal(q.modelInfos(listing, q.SITES["qoder-cn"]).length, 0);

  const quotaErr = q.failure(
    403,
    JSON.stringify({
      code: "101400",
      upstream_code: "insufficient_quota",
      message: 'data: {"error":{"message":"Org shared credits exhausted"}}',
    }),
  );
  assert.equal(quotaErr.status, 429);
  assert.equal(quotaErr.allowance, true);
  assert.match(quotaErr.message, /Org shared credits exhausted/u);

  const winSpec = q.runtimeSpawnSpec(
    "C:\\Tools\\my runtime.cmd",
    ["3", "--account-stdin"],
    "win32",
    { ComSpec: "C:\\Windows\\System32\\cmd.exe" },
  );
  assert.equal(winSpec.file, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(winSpec.options.windowsVerbatimArguments, true);
  assert.deepEqual(winSpec.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.throws(
    () => q.runtimeSpawnSpec("C:\\Tools\\bad\n.cmd", ["3"], "win32", {}),
    /line break or NUL/u,
  );
});

test("R10: MiniMax 0.2.23 modelUnpaid 403 marker & maxContext, Kiro 0.1.57 sync throw guard, Grok 0.2.17 cleanup", async () => {
  const mmRaw = await readFile(resolve(VENDOR_DIR, "minimax/index.mjs.source"), "utf8");
  const mmPatched = applyProviderCompatibility("minimax/index.mjs", mmRaw);
  assert.match(mmPatched, /x-lcode-minimax-model-refusal/u);
  assert.match(mmPatched, /return answer\(site, res, did, requestModel\(body\)\)/u);
  assert.match(mmPatched, /maxContext: m\.most/u);

  const kiroRaw = await readFile(resolve(VENDOR_DIR, "kiro/index.mjs.source"), "utf8");
  const kiroPatched = applyProviderCompatibility("kiro/index.mjs", kiroRaw);
  assert.match(kiroPatched, /try \{ run\(bin, \["debug", "refresh-auth-token"\]/u);
  assert.match(kiroPatched, /\["node", "sqlite"\]\.join\(":"\)/u);

  const grokRaw = await readFile(resolve(VENDOR_DIR, "grok/index.mjs.source"), "utf8");
  const grokPatched = applyProviderCompatibility("grok/index.mjs", grokRaw);
  assert.match(grokPatched, /clearTimeout\(timer\)/u);
  assert.match(grokPatched, /if \(!child\) throw new Error\(`could not start grok login:/u);
});

test("R10: Trae 0.2.66 quiet stream timeout (no hidden POST retry), 3s billing settle, and CN 4011 classification", async () => {
  const trae = await loadPatchedVendorHelper("trae/index.mjs", "{ _internal, sse, SITES }");
  assert.equal(trae._internal.BILLING_WAIT.stream, 3000);
  assert.equal(trae._internal.BILLING_WAIT.body, 3000);

  const prevHead = process.env.LCODE_TRAE_STREAM_HEAD_MS;
  process.env.LCODE_TRAE_STREAM_HEAD_MS = "40";
  try {
    const hung = new ReadableStream({ start() {} });
    await assert.rejects(
      async () => {
        for await (const _ of trae.sse(hung)) {
          // never yields
        }
      },
      (err) => err?.name === "Quiet" && err?.phase === "head",
    );
  } finally {
    if (prevHead === undefined) delete process.env.LCODE_TRAE_STREAM_HEAD_MS;
    else process.env.LCODE_TRAE_STREAM_HEAD_MS = prevHead;
  }

  const first4011 = trae._internal.classifyTraeCn4011(
    trae.SITES["trae-cn"],
    "rate limit",
    "acct-r10",
  );
  assert.equal(first4011.status, 429);
  assert.equal(first4011.headers.get("retry-after"), null);
  assert.match(await first4011.text(), /\(code 4011\)/u);

  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 31 * 60_000;
    const sustained = trae._internal.classifyTraeCn4011(
      trae.SITES["trae-cn"],
      "rate limit",
      "acct-r10",
    );
    assert.equal(sustained.status, 429);
    assert.equal(sustained.headers.get("retry-after"), "1800");
    trae._internal.recordTraeCnAnswered("acct-r10");
    const afterOk = trae._internal.classifyTraeCn4011(
      trae.SITES["trae-cn"],
      "rate limit",
      "acct-r10",
    );
    assert.equal(afterOk.headers.get("retry-after"), null);
  } finally {
    Date.now = realNow;
  }
});

test("R10: Agy-CLI Neon 512K, degraded empty-catalog 502, foldOverfull/foldLooping, and Windows rename retry+rollback", async () => {
  const agy = await loadPatchedVendor("agy-cli/index.mjs", [
    "modelLimits",
    "isCatalogDegraded",
    "degradedSessionError",
    "Proc",
  ]);
  assert.deepEqual(agy.modelLimits("gemini-4-neon-high"), { context: 524_288, output: 65_536 });
  assert.equal(agy.isCatalogDegraded({ models: { availableModels: [] } }, [], []), true);
  assert.equal(
    agy.isCatalogDegraded({ models: { currentModelId: "gemini-4-neon" } }, [], ["gemini-4-neon"]),
    false,
  );
  const degradedErr = agy.degradedSessionError("gemini-4-neon");
  assert.equal(degradedErr.statusCode, 502);
  assert.equal(degradedErr.code, "degraded_session");

  const fakeProc = Object.create(agy.Proc.prototype);
  fakeProc.model = "gemini-4-neon";
  fakeProc.toldWindow = 250_000;
  assert.ok(fakeProc.foldOverfull());
  fakeProc.toldWindow = 100_000;
  assert.equal(fakeProc.foldOverfull(), null);
  fakeProc.turnSeq = 3;
  fakeProc.foldReusedAtTurn = 2;
  assert.equal(fakeProc.foldLooping(), true);
  fakeProc.turnSeq = 5;
  assert.equal(fakeProc.foldLooping(), false);

  const dir = await mkdtemp(join(tmpdir(), "lcode-agy-rename-"));
  try {
    const bin = join(dir, "agy.exe");
    const payloadBytes = Buffer.from("MZ-fake-agy-v2");
    const sha512 = createHash("sha512").update(payloadBytes).digest("hex");
    const fakeFetch = async (url) => {
      if (url.endsWith(".json")) {
        return new Response(
          JSON.stringify({ version: "1.5.31", url: "https://example.test/agy.exe", sha512 }),
        );
      }
      return new Response(payloadBytes);
    };

    let ebusyLeft = 2;
    await ensureManagedAgy({
      bin,
      platform: "windows_amd64",
      _test: {
        fetch: fakeFetch,
        probe: async () => {},
        renameRetries: 3,
        renameDelayMs: 1,
        rename: async (from, to) => {
          if (to === bin && ebusyLeft > 0) {
            ebusyLeft--;
            throw Object.assign(new Error("busy"), { code: "EBUSY" });
          }
          await fsRename(from, to);
        },
      },
    });
    assert.equal(await readFile(bin, "utf8"), "MZ-fake-agy-v2");

    const bin2 = join(dir, "subdir", "agy.exe");
    await mkdir(join(dir, "subdir"), { recursive: true });
    let rolledBack = false;
    await assert.rejects(
      ensureManagedAgy({
        bin: bin2,
        platform: "windows_amd64",
        _test: {
          fetch: fakeFetch,
          probe: async () => {
            await writeFile(bin2, "MZ-prior-bin");
          },
          renameRetries: 1,
          renameDelayMs: 1,
          rename: async (from, to) => {
            if (to === bin2 && from.includes(".agy-stage-")) {
              throw Object.assign(new Error("locked"), { code: "EBUSY" });
            }
            if (to === bin2 && from.includes(".old-")) {
              rolledBack = true;
            }
            await fsRename(from, to);
          },
        },
      }),
      /OAUTH_AGY_INSTALL_FAILED/u,
    );
    assert.equal(rolledBack, true);
    assert.equal(await readFile(bin2, "utf8"), "MZ-prior-bin");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
