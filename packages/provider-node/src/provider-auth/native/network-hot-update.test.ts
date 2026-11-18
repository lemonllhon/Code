// 行为契约见 specs/oauth-proxy-hot-update.md：保留 driver，后续实际 HTTP 请求读取新策略。
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { createServer as httpsServer } from "node:https";
import { createServer as httpServer } from "node:http";
import { connect, type Socket, type AddressInfo } from "node:net";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAuthDriver } from "../index.js";
import {
  resolveProviderNetworkOptions,
  type HostApiNetworkOptions,
} from "../../provider-network.js";
import type { AuthDriverContext, AuthGrant } from "../driver.js";
import type { ProviderConfigObject } from "@lcode/provider";
import type { ProxyProfile } from "@lcode/shared/network-proxy";

async function routes(t: import("node:test").TestContext) {
  const forge = createRequire(new URL("../../../../services/package.json", import.meta.url))(
    "node-forge",
  );
  const keys = forge.pki.rsa.generateKeyPair(2048),
    cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  cert.setSubject([{ name: "commonName", value: "OAuth network fixture" }]);
  cert.setIssuer(cert.subject.attributes);
  cert.setExtensions([
    { name: "basicConstraints", cA: true },
    {
      name: "subjectAltName",
      altNames: [
        "chatgpt.com",
        "api.openai.com",
        "api.github.com",
        "cloudcode-pa.googleapis.com",
      ].map((value) => ({ type: 2, value })),
    },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const pem = forge.pki.certificateToPem(cert);
  const folder = await mkdtemp(join(tmpdir(), "lcode-native-network-"));
  const caCertPath = join(folder, "fixture-ca.pem");
  await writeFile(caCertPath, pem);
  const sockets = new Set<Socket>();
  const requests: { route: string; path: string }[] = [];
  const credentials: { route: string; auth?: string }[] = [];
  const servers: ReturnType<typeof httpServer>[] = [];
  const remember = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  };
  const urls: string[] = [];
  for (const route of ["A", "B"]) {
    const target = httpsServer(
      { cert: pem, key: forge.pki.privateKeyToPem(keys.privateKey) },
      (req, res) => {
        req.resume();
        requests.push({ route, path: req.url! });
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({ fixtureRoute: route, models: [{ id: route }], flags: [], buckets: [] }),
        );
      },
    );
    target.on("connection", remember);
    target.listen(0, "127.0.0.1");
    await once(target, "listening");
    servers.push(target);
    const proxy = httpServer();
    proxy.on("connect", (req, client, head) => {
      remember(client as Socket);
      credentials.push({ route, auth: req.headers["proxy-authorization"] });
      const upstream = connect((target.address() as AddressInfo).port, "127.0.0.1");
      remember(upstream);
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    servers.push(proxy);
    urls.push(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
  }
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
    await rm(folder, { recursive: true, force: true });
  });
  return { caCertPath, urls, requests, credentials };
}

test(
  "all native HTTP OAuth channels use changed default/profile proxy and credentials on the same driver",
  { timeout: 30_000 },
  async (t) => {
    const fixture = await routes(t);
    for (const channel of ["codex", "chatgpt-api", "copilot", "gemini"]) {
      await t.test(channel, async () => {
        let defaults: HostApiNetworkOptions = {
          httpProxy: fixture.urls[0],
          caCertPath: fixture.caCertPath,
        };
        let network: ProviderConfigObject["network"] = { mode: "default" };
        let profiles: readonly ProxyProfile[] = [];
        let reads = 0;
        const driver = await createAuthDriver(channel, {
          resolveNetwork: async () => {
            reads++;
            return resolveProviderNetworkOptions(network, defaults, profiles);
          },
        });
        const grant: AuthGrant = {
          type: "oauth",
          access: "fixture-access",
          refresh: "fixture-refresh",
          expires: Date.now() + 3_600_000,
          projectId: "fixture-project",
          projectReady: true,
        };
        const context: AuthDriverContext = {
          read: async () => grant,
          write: async () => assert.fail("fresh fixture credential must not be changed"),
        };
        const read = async (route: string) => {
          const before = fixture.requests.length;
          if (channel === "chatgpt-api") assert.equal((await driver.models(context))[0]?.id, route);
          else
            assert.equal(
              ((await driver.quota!(context)) as { fixtureRoute: string }).fixtureRoute,
              route,
            );
          assert.ok(fixture.requests.length > before);
          assert.ok(fixture.requests.slice(before).every((request) => request.route === route));
        };
        try {
          await read("A");
          defaults = { ...defaults, httpProxy: fixture.urls[1] };
          await read("B");
          network = { mode: "profile", profileId: "fixture-profile" };
          profiles = [
            {
              id: "fixture-profile",
              name: "fixture",
              httpProxy: fixture.urls[0]!,
              caCertPath: fixture.caCertPath,
            },
          ];
          await read("A");
          const changed = new URL(fixture.urls[1]!);
          changed.username = "fixture-user";
          changed.password = "fixture-rotated-password";
          profiles = [{ ...profiles[0]!, httpProxy: changed.href }];
          await read("B");
          assert.equal(
            fixture.credentials.at(-1)?.auth,
            `Basic ${Buffer.from("fixture-user:fixture-rotated-password").toString("base64")}`,
          );
          changed.password = "fixture-second-password";
          profiles = [{ ...profiles[0]!, httpProxy: changed.href }];
          await read("B");
          assert.equal(
            fixture.credentials.at(-1)?.auth,
            `Basic ${Buffer.from("fixture-user:fixture-second-password").toString("base64")}`,
            "credential changes at the same proxy address create an authenticated new connection",
          );
          const resolved = resolveProviderNetworkOptions(network, defaults, profiles);
          profiles = [{ ...profiles[0]!, name: "renamed fixture" }];
          assert.deepEqual(
            resolveProviderNetworkOptions(network, defaults, profiles),
            resolved,
            "profile display names do not change the effective execution policy",
          );
          await read("B");
          assert.ok(reads >= 6, "every network operation resolves the current owner settings");
        } finally {
          await driver.dispose?.();
        }
      });
    }
  },
);
