import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, copyFile, chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPluginAuthFixtureDriver } from "../plugins.js";
import type { AuthGrant } from "../driver.js";

async function setup(t: import("node:test").TestContext, stage: string) {
  const root = await mkdtemp(join(tmpdir(), "lcode ACP 诊断-"));
  const script = join(root, "fixture.mjs");
  await copyFile(new URL("./agy-cli-startup-fixture.mjs", import.meta.url), script);
  await writeFile(join(root, "startup-mode"), stage);
  const command = join(root, process.platform === "win32" ? "agy.cmd" : "agy");
  await writeFile(
    command,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "%~dp0fixture.mjs" %*\r\n`
      : `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,
  );
  await chmod(command, 0o700);
  const home = join(root, "state/lcode-agy-bridge/accounts/aabbccdd/.gemini/antigravity-cli");
  await mkdir(home, { recursive: true });
  await writeFile(
    join(home, "antigravity-oauth-token"),
    JSON.stringify({
      token: { access_token: "fixture", refresh_token: "fixture", expiry: "2030-01-01T00:00:00Z" },
      auth_method: "consumer",
      id_token_email: "fixture@example.test",
    }),
  );
  const grant: AuthGrant = {
    type: "api",
    key: "agy:aabbccdd",
    accountId: "fixture@example.test",
    metadata: { agyHome: "aabbccdd" },
  };
  const oldBudget = process.env.AGY_BRIDGE_START_TIMEOUT_MS;
  process.env.AGY_BRIDGE_START_TIMEOUT_MS = "1200";
  const driver = createPluginAuthFixtureDriver(
    "antigravity-cli",
    "http://127.0.0.1:1",
    undefined,
    root,
  )!;
  t.after(async () => {
    await driver.dispose?.();
    if (oldBudget === undefined) delete process.env.AGY_BRIDGE_START_TIMEOUT_MS;
    else process.env.AGY_BRIDGE_START_TIMEOUT_MS = oldBudget;
    await rm(root, { recursive: true, force: true });
  });
  const fetch = (signal?: AbortSignal) =>
    driver.fetch(
      new Request("https://agy.lcode.invalid/v1/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "gemini-fixture",
          max_tokens: 10,
          messages: [{ role: "user", content: "fixture" }],
          ...(stage === "mcp_tools"
            ? { tools: [{ name: "lookup", input_schema: { type: "object" } }] }
            : {}),
        }),
      }),
      {
        signal,
        routingSingleAttempt: true,
        requestSessionKey: "fixture-workspace/remote/session",
        read: async () => grant,
        write: async () => assert.fail("inference must not write credentials"),
      },
    );
  return { fetch };
}

for (const stage of ["initialize", "session_new", "model_select", "mcp_tools", "exit"])
  test(
    `production Worker preserves safe ACP startup ${stage} diagnosis`,
    { timeout: 15000 },
    async (t) => {
      const f = await setup(t, stage);
      const response = await f.fetch();
      const wire = await response.text();
      assert.equal(response.status, stage === "exit" ? 502 : 504, wire);
      const { error } = JSON.parse(wire);
      assert.equal(
        error.code,
        stage === "exit" ? "OAUTH_AGY_ACP_PROCESS_EXITED" : "OAUTH_AGY_ACP_START_TIMEOUT",
      );
      assert.equal(error.diagnostic.stage, stage === "exit" ? "initialize" : stage);
      assert.equal(error.diagnostic.budgetMs, 1200);
      assert.equal(error.diagnostic.process, stage === "exit" ? "exited" : "started");
      assert.equal(error.diagnostic.stderr, "present");
      assert.match(error.message, /Check supplier proxy\/network/);
      assert.doesNotMatch(
        wire,
        /fixture-private-token|private-account|example.test|proxy.invalid|user:pass/,
      );
    },
  );

test(
  "production Worker ACP startup cancellation keeps AbortError",
  { timeout: 15000 },
  async (t) => {
    const f = await setup(t, "initialize"),
      controller = new AbortController();
    const result = f.fetch(controller.signal);
    const rejected = assert.rejects(result, { name: "AbortError" });
    setTimeout(() => controller.abort(), 300);
    await rejected;
  },
);
