import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import {
  isConcurrencyLimitResponse,
  readContentRefusalCode,
  readRateLimitHint,
} from "@lcode/provider";
import { normalizeContentRefusalResponse } from "./content-refusal.js";
import type { AuthDriverContext, AuthGrant } from "./provider-auth/driver.js";
import { ClaudeAuthDriver } from "./provider-auth/native/claude.js";
import { claudeEnvironment, claudeGrant } from "./provider-auth/native/claude-process.js";
import type { ClaudeSpawner } from "./provider-auth/native/claude-session.js";
import { codexCatalogVersion } from "./provider-auth/native/codex-catalog-version.js";
import { defaultLocalIO } from "./provider-auth/native/local-io.js";
import { OpenAIAuthDriver } from "./provider-auth/native/openai.js";
import { prepareResponses } from "./provider-auth/native/openai-request.js";

test("P02: readContentRefusalCode recognizes Anthropic safeguards/AUP, SenseTime 100041, and sensitive finish without false positives", () => {
  assert.equal(readContentRefusalCode({ error: { code: "safeguards" } }), "safeguards");
  assert.equal(readContentRefusalCode({ error: { code: "refusal" } }), "refusal");
  assert.equal(
    readContentRefusalCode({
      error: {
        type: "api_error",
        message:
          "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup)",
      },
    }),
    "safeguards",
  );
  assert.equal(
    readContentRefusalCode({
      error: {
        type: "invalid_request_error",
        message: "Output blocked by content filtering policy",
      },
    }),
    "safeguards",
  );
  assert.equal(
    readContentRefusalCode({
      error: {
        code: 100041,
        type: "invalid_request_error",
        message: "Inappropriate input/output rejected for security reasons",
      },
    }),
    "content_policy_rejected",
  );
  assert.equal(
    readContentRefusalCode({ choices: [{ finish_reason: "sensitive" }] }),
    "content_policy_rejected",
  );
  // 负例：不能匹配普通消息文本或非安全拒绝的 100041。
  assert.equal(readContentRefusalCode({ error: { message: "content_filter" } }), undefined);
  assert.equal(
    readContentRefusalCode({ error: { code: 100041, message: "bad param" } }),
    undefined,
  );
});

test("P02: Claude CLI synthetic refusal and safeguards errors map to HTTP 400 with structured refusal code", async () => {
  const fixture = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.once('line', (line) => {
  if (line.includes('trigger-synthetic-refusal')) {
    process.stdout.write(JSON.stringify({
      type: 'assistant',
      message: {
        model: '<synthetic>',
        stop_reason: 'refusal',
        content: [{ type: 'text', text: "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup)" }]
      }
    }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'result', is_error: true, api_error_status: 0, stop_reason: 'refusal' }) + '\\n');
  } else {
    process.stdout.write(JSON.stringify({
      type: 'result',
      is_error: true,
      api_error_status: 0,
      result: 'Your request was refused by Anthropic safeguards.'
    }) + '\\n');
  }
  rl.close();
});
`;
  const runner: ClaudeSpawner = (args, dir, additions) =>
    spawn(process.execPath, ["--input-type=module", "-e", fixture, "--", ...args], {
      cwd: dir,
      env: { ...claudeEnvironment(dir), ...additions },
      windowsHide: true,
      shell: false,
      stdio: "pipe",
    });
  const driver = new ClaudeAuthDriver(runner);
  let grant: AuthGrant = claudeGrant({
    claudeAiOauth: {
      accessToken: "fixture-access",
      refreshToken: "fixture-refresh",
      expiresAt: Date.now() + 3600_000,
    },
  });
  const context: AuthDriverContext = {
    connectionId: "claude-refusal-fixture",
    read: async () => grant,
    write: async (value) => {
      grant = value;
    },
  };
  try {
    for (const prompt of ["trigger-synthetic-refusal", "trigger-result-safeguards"]) {
      const raw = await driver.fetch(
        new Request("https://api.anthropic.com/v1/messages", {
          method: "POST",
          body: JSON.stringify({
            model: "sonnet",
            stream: false,
            messages: [{ role: "user", content: prompt }],
          }),
        }),
        context,
      );
      const response = await normalizeContentRefusalResponse(raw, "claude");
      assert.equal(response.status, 400);
      assert.ok(response.headers.get("x-lcode-content-refusal"));
      const body = (await response.json()) as { error?: { type?: string; code?: string } };
      assert.equal(body.error?.type, "invalid_request_error");
      assert.ok(body.error?.code === "safeguards" || body.error?.code === "refusal");
    }
  } finally {
    await driver.dispose();
  }
});

test("P03: 403 concurrency limit is classified as transient rate limit and never blocks account permanently", async () => {
  const kimi403 = {
    error: {
      type: "access_terminated_error",
      message:
        "You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.",
    },
  };
  assert.equal(isConcurrencyLimitResponse(403, kimi403), true);
  assert.equal(
    isConcurrencyLimitResponse(403, { error: { message: "并发请求超限，请稍后重试" } }),
    true,
  );
  assert.equal(
    isConcurrencyLimitResponse(429, { error: { message: "并发数过高，请稍后重试" } }),
    true,
  );
  // 负例：余额不足、长周期配额、封禁或普通 403 绝不能误判为瞬态并发限流。
  assert.equal(
    isConcurrencyLimitResponse(403, {
      error: {
        message: "You've reached your concurrent request limit due to insufficient balance.",
      },
    }),
    false,
  );
  assert.equal(
    isConcurrencyLimitResponse(403, {
      error: { message: "You've reached your 5-hour usage limit." },
    }),
    false,
  );
  assert.equal(
    isConcurrencyLimitResponse(403, { error: { message: "rate limit exceeded for plan" } }),
    false,
  );
  assert.equal(isConcurrencyLimitResponse(403, { error: { message: "Forbidden" } }), false);
  assert.equal(isConcurrencyLimitResponse(401, kimi403), false);

  const normalized = await normalizeContentRefusalResponse(Response.json(kimi403, { status: 403 }));
  assert.equal(normalized.status, 429);
  assert.equal(normalized.headers.get("x-lcode-concurrency-limit"), "true");
  assert.equal(normalized.headers.get("x-lcode-upstream-status"), "403");
  const hint = readRateLimitHint(normalized.headers);
  assert.equal(hint.scope, "key");
  assert.equal(hint.delayMs, 5_000);
});

test("P04: Codex client_version raises floor to 0.177.0, strips prerelease suffixes, maps persistent effort, and formats OS User-Agent", async () => {
  assert.equal(
    await codexCatalogVersion({
      ...defaultLocalIO,
      run: async () => "",
      environment: { PATH: "/fixture/bin" },
      platform: "linux",
      read: async () => JSON.stringify({ name: "@openai/codex", version: "0.176.1" }),
    }),
    "0.177.0",
  );
  assert.equal(
    await codexCatalogVersion({
      ...defaultLocalIO,
      run: async () => "",
      environment: { PATH: "/fixture/bin" },
      platform: "linux",
      read: async () => JSON.stringify({ name: "@openai/codex", version: "0.177.0-alpha.2.1" }),
    }),
    "0.177.0",
  );
  assert.equal(
    await codexCatalogVersion({
      ...defaultLocalIO,
      run: async () => "codex-cli 0.181.2-rc.1\n",
      isExecutable: async () => true,
      environment: { PATH: "/fixture/bin" },
      platform: "linux",
      read: async () => "",
    }),
    "0.181.2",
  );

  const prepared = prepareResponses(
    {
      model: "gpt-6.3-astra",
      reasoning: { effort: "persistent" },
      input: [{ role: "user", content: "hi" }],
    },
    "codex",
  );
  assert.equal((prepared.reasoning as { effort?: string }).effort, "disabled");

  const requests: Request[] = [];
  const driver = new OpenAIAuthDriver(
    "codex",
    async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({ models: [{ slug: "gpt-6.3-astra", display_name: "GPT-6.3 Astra" }] });
    },
    {
      ...defaultLocalIO,
      run: async () => "",
      environment: { PATH: "/fixture/bin" },
      platform: "linux",
      read: async (file) => {
        if (file === "/etc/os-release") return 'ID=ubuntu\nVERSION_ID="24.04"\n';
        return JSON.stringify({ name: "@openai/codex", version: "0.177.0-alpha.2.1" });
      },
    },
  );
  try {
    await driver.models({
      read: async () => ({ type: "oauth", access: "fixture", expires: Date.now() + 3600_000 }),
      write: async () => {},
    });
    const ua = requests[0]!.headers.get("user-agent") ?? "";
    assert.match(ua, /^codex_cli_rs\/0\.177\.0 \(Ubuntu 24\.4\.0; (?:x86_64|aarch64|[^)]+)\)/);
  } finally {
    await driver.dispose();
  }
});
