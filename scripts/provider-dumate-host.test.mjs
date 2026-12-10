import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createCipheriv } from "node:crypto";
import { createServer } from "node:http";

import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createPluginAuthFixtureDriver } from "../packages/provider-node/src/provider-auth/plugins.ts";
import { ProviderAccounts } from "../packages/services/src/domains/providers/model-provider/providerAccounts.ts";
import { sdkResponse } from "../packages/services/src/domains/providers/testing/providerAccountSdk.fixture.ts";

test(
  "DuMate production Host, Worker and SDK generate/stream survive cold account restore",
  { timeout: 30000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-dumate-host-"));
    const key = Buffer.alloc(32, 7),
      iv = Buffer.alloc(12, 3),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([
      cipher.update(
        JSON.stringify([
          { name: "bce-sessionid", value: "fixture", domain: ".baidu.com" },
          { name: "bce-user-info", value: "fixture", domain: ".baidu.com" },
        ]),
      ),
      cipher.final(),
    ]);
    await writeFile(join(directory, ".cookie-key"), key);
    await writeFile(
      join(directory, "auth.json"),
      JSON.stringify({
        activeProfileId: "active",
        accountProfiles: [{ profileId: "active", bceAccountId: "fixture-account" }],
        cookies: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64"),
      }),
    );
    const catalog = join(directory, "qianfan_desk_xdg", "fixture-account", "config", "opencode");
    await mkdir(catalog, { recursive: true });
    await writeFile(
      join(catalog, "opencode.json"),
      JSON.stringify({
        provider: {
          QianfanPersonalQuota: {
            apiKey: "must-not-import",
            models: {
              model: { id: "model", limit: { context: 1000000, output: 384000 }, tool_call: true },
            },
          },
        },
      }),
    );
    let posts = 0;
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (req.url === "/gateway/apis/v1/chat/completions") {
        posts++;
        assert.equal(req.headers.authorization, "Bearer fixture-gateway");
        assert.equal(req.headers.cookie, undefined);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(body.model, "model");
        assert.equal(body.stream, true);
        const response = sdkResponse("openai-chat-completions", true);
        res.writeHead(200, Object.fromEntries(response.headers));
        res.end(await response.text());
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          code: 0,
          result:
            req.url === "/api/dumate/user/info"
              ? { bceAccountId: "fixture-account" }
              : req.url === "/api/dumate/app/token/get"
                ? { token: "fixture-gateway" }
                : req.url?.startsWith("/api/dumate/points/quota_overview")
                  ? { totalPoints: 1000, usedPoints: 250 }
                  : { hasIssued: true, totalTimes: 1 },
        }),
      );
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const saved = new Map();
    const options = {
      lockPath: join(directory, "accounts"),
      channels: [{ id: "dumate", name: "Baidu DuMate" }],
      credentials: {
        load: async (id) => saved.get(id) ?? null,
        save: async (id, value) => {
          saved.set(id, value);
        },
        delete: async (id) => {
          saved.delete(id);
        },
      },
      factory: async () => createPluginAuthFixtureDriver("dumate", origin, undefined, directory),
    };
    let service = new ProviderAccounts(options);
    t.after(async () => {
      await service.dispose();
      server.closeAllConnections();
      await new Promise((done) => server.close(() => done()));
      await rm(directory, { recursive: true, force: true });
    });
    const login = await service.startAuthorization({ channelId: "dumate", methodId: "0" });
    if (login.status === "pending") await service.completeAuthorization(login.attemptId, "");
    const first = (await service.getView()).accounts[0];
    assert.ok(first);
    assert.equal(first.models[0].contextWindow, 1000000);
    assert.doesNotMatch(
      JSON.stringify(await service.getView()),
      /bce-sessionid|must-not-import|fixture-gateway/,
    );
    for (const mode of ["generate", "stream"]) {
      if (mode === "stream") {
        await service.dispose();
        await rm(join(directory, "auth.json"));
        await rm(join(catalog, "opencode.json"));
        service = new ProviderAccounts(options);
        assert.equal((await service.getView()).accounts[0].connectionId, first.connectionId);
      }
      await service.getQuota(first.connectionId, true);
      const invocation = {
        capability: "single-attempt-routing-v1",
        createdAt: Date.now(),
        workspaceKey: "fixture-workspace",
        ...(mode === "stream" ? { remoteSessionId: "fixture-remote" } : {}),
        sessionId: `fixture-${mode}`,
        attemptId: `fixture-${mode}`,
        turnId: `fixture-${mode}`,
        tokens: { input: 40, output: 20, total: 60, quality: "bound" },
        compatibilityKey: "fixture",
      };
      const auth = await service.resolveRequestAuth(
        "dumate",
        "model",
        "openai-chat-completions",
        `fixture-${mode}`,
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
      t.after(() => {
        child.kill();
      });
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (bytes) => {
        stdout += String(bytes);
      });
      child.stderr.on("data", (bytes) => {
        stderr += String(bytes);
      });
      child.stdin.end(JSON.stringify({ auth, mode }));
      const code = await new Promise((done, reject) => {
        child.once("error", reject);
        child.once("close", done);
      });
      assert.equal(code, 0, stderr);
      assert.equal(JSON.parse(stdout).text, "ok");
    }
    assert.equal(posts, 2);
  },
);
