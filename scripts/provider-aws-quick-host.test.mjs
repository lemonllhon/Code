import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPluginAuthFixtureDriver } from "../packages/provider-node/src/provider-auth/plugins.ts";
import { ProviderAccounts } from "../packages/services/src/model-provider/providerAccounts.ts";
import {
  quickFixture,
  fixtureSession,
} from "../packages/provider-node/src/provider-auth/plugins/aws-quick-test-support.ts";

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
