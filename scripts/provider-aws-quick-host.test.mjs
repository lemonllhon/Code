import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { Worker } from "node:worker_threads";
import { PluginWorkerTransport } from "../packages/provider-node/src/provider-auth/plugins/transport.ts";
import { PLUGIN_WORKER_SOURCE } from "../packages/provider-node/src/provider-auth/plugins/worker-source.ts";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPluginAuthFixtureDriver } from "../packages/provider-node/src/provider-auth/plugins.ts";
import { ProviderAccounts } from "../packages/services/src/domains/providers/model-provider/providerAccounts.ts";
import { ProviderAccountTransport } from "../packages/services/src/domains/providers/model-provider/providerAccountTransport.ts";
import {
  quickFixture,
  fixtureSession,
  encodeEvent,
} from "../packages/provider-node/src/provider-auth/plugins/aws-quick-test-support.ts";

test(
  "Quick production Host flushes real SSE headers before the delayed first body",
  { timeout: 10000 },
  async (t) => {
    let release;
    let started;
    const received = new Promise((resolve) => {
      started = resolve;
    });
    const f = await quickFixture(t, {
      reply: (payload, socket) => {
        release = () => {
          for (const event of [
            { type: "text_delta", payload: { delta: "after headers" } },
            { type: "message_complete", payload: {} },
          ])
            socket.send(encodeEvent({ ...event, thread_id: payload.thread_id }));
        };
        started();
        return [];
      },
    });
    const driver = new PluginWorkerTransport(
      "aws-quick",
      f.origin,
      undefined,
      undefined,
      undefined,
      {
        worker: new Worker(PLUGIN_WORKER_SOURCE, {
          eval: true,
          execArgv: [],
          workerData: {
            channel: "aws-quick",
            fixtureOrigin: f.origin,
            awsQuickFixtureTiming: { headerWaitMs: 25, idleTimeoutMs: 2000 },
          },
          stdout: true,
          stderr: true,
        }),
      },
    );
    t.after(() => driver.dispose());
    const transport = new ProviderAccountTransport(async (_ticket, request) =>
      driver.fetch(f.request([{ role: "user", content: "fixture" }], { stream: true }), {
        ...f.context,
        signal: request.signal,
      }),
    );
    t.after(() => transport.dispose());
    const auth = await transport.issue("aws-quick", "smart", "openai-chat-completions");
    const response = await fetch(auth.baseURL + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + auth.apiKey },
      body: JSON.stringify({ model: "smart" }),
    });
    assert.equal(response.status, 200);
    assert.equal(
      f.packets.filter((p) => p.type === "stop_generation").length,
      0,
      "headers must not wait for the idle timeout",
    );
    await received;
    release();
    const body = await response.text();
    assert.match(body, /after headers/);
    assert.match(body, /\[DONE\]/);
    assert.equal(f.turns.length, 1);
  },
);

for (const failure of ["frame", "schema"]) {
  test(`Quick Host and SDK ${failure} rejection is terminal with a five-attempt retry budget`, async (t) => {
    const f = await quickFixture(t);
    let attempts = 0;
    const transport = new ProviderAccountTransport(async (_ticket, request) => {
      attempts++;
      const body = JSON.parse(await request.text());
      if (failure === "schema")
        body.tools = [
          {
            type: "function",
            function: { name: "fixture", parameters: { type: "array", items: { type: "string" } } },
          },
        ];
      return f.driver.fetch(
        new Request("https://quick.aws.com/lcode-aws-quick/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: request.signal,
        }),
        f.context,
      );
    });
    t.after(() => transport.dispose());
    const auth = {
      ...(await transport.issue("aws-quick", "smart", "openai-chat-completions")),
      protocol: "openai-chat-completions",
    };
    const request =
      failure === "frame"
        ? {
            messages: [
              { role: "system", content: "大".repeat(22000) },
              { role: "user", content: "answer" },
            ],
          }
        : { messages: [{ role: "user", content: "answer" }] };
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        resolve("apps/lcode-cli/packages/adapters/src/model/api-key-oauth-sdk.fixture.ts"),
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    t.after(() => child.kill());
    let stderr = "";
    child.stderr.on("data", (bytes) => {
      stderr += bytes;
    });
    child.stdout.resume();
    child.stdin.end(
      JSON.stringify({
        auth,
        mode: "stream",
        channelId: "aws-quick",
        modelId: "smart",
        request,
        retryAttempts: 5,
      }),
    );
    const code = await new Promise((done, reject) => {
      child.once("error", reject);
      child.once("close", done);
    });
    assert.notEqual(code, 0);
    assert.match(
      stderr,
      failure === "frame" ? /single-frame limit/i : /tool schema is incompatible/i,
    );
    assert.equal(attempts, 1, "terminal input errors must not consume the remaining retry budget");
    assert.equal(f.turns.length, 0);
  });
}

test(
  "Amazon Quick production Host, Worker and SDK generate/stream survive cold account restore",
  { timeout: 30000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-quick-host-"));
    const f = await quickFixture(t, {
      reply: () => [
        { type: "text_delta", payload: { delta: "ok" } },
        { type: "turn_usage", payload: { input_tokens: 10, output_tokens: 2 } },
        { type: "message_complete", payload: {} },
      ],
    });
    const snapshot = join(directory, "aws-quick-session.json");
    await writeFile(snapshot, JSON.stringify(fixtureSession()));
    const saved = new Map();
    const options = {
      lockPath: join(directory, "accounts"),
      channels: [{ id: "aws-quick", name: "Amazon Quick" }],
      credentials: {
        load: async (id) => saved.get(id) ?? null,
        save: async (id, value) => {
          saved.set(id, value);
        },
        delete: async (id) => {
          saved.delete(id);
        },
      },
      factory: async () =>
        createPluginAuthFixtureDriver("aws-quick", f.origin, undefined, directory),
    };
    let service = new ProviderAccounts(options);
    t.after(async () => {
      await service.dispose();
      await rm(directory, { recursive: true, force: true });
    });
    const login = await service.startAuthorization({ channelId: "aws-quick", methodId: "2" });
    if (login.status === "pending") await service.completeAuthorization(login.attemptId, "");
    const account = (await service.getView()).accounts[0];
    assert.ok(account);
    assert.equal(account.models.length, 4);
    assert.doesNotMatch(
      JSON.stringify(await service.getView()),
      /fixture-token|fixture-refresh|fixture-secret/,
    );
    for (const mode of ["generate", "stream"]) {
      if (mode === "stream") {
        await service.dispose();
        await rm(snapshot);
        service = new ProviderAccounts(options);
        assert.equal((await service.getView()).accounts[0].connectionId, account.connectionId);
      }
      await service.getQuota(account.connectionId, true);
      const invocation = {
        capability: "single-attempt-routing-v1",
        createdAt: Date.now(),
        workspaceKey: "fixture-workspace",
        ...(mode === "stream" ? { remoteSessionId: "fixture-remote" } : {}),
        sessionId: mode,
        attemptId: mode,
        turnId: mode,
        tokens: { input: 40, output: 20, total: 60, quality: "bound" },
        compatibilityKey: "fixture",
      };
      const auth = await service.resolveRequestAuth(
        "aws-quick",
        "smart",
        "openai-chat-completions",
        mode,
        invocation,
      );
      const child = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          resolve("apps/lcode-cli/packages/adapters/src/model/api-key-oauth-sdk.fixture.ts"),
        ],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      t.after(() => child.kill());
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (bytes) => {
        stdout += bytes;
      });
      child.stderr.on("data", (bytes) => {
        stderr += bytes;
      });
      child.stdin.end(JSON.stringify({ auth, mode, channelId: "aws-quick", modelId: "smart" }));
      const code = await new Promise((done, reject) => {
        child.once("error", reject);
        child.once("close", done);
      });
      assert.equal(code, 0, stderr);
      assert.equal(JSON.parse(stdout).text, "ok");
    }
    assert.equal(f.turns.length, 2);
  },
);
