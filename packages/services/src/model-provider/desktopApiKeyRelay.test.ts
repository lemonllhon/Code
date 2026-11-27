import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { parseProviderConfig, type Provider } from "@lcode/provider";
import { createHostApiNetworkTransport } from "@lcode/provider-node";
import {
  createDesktopApiKeyRelay,
  endpointKey,
  prepareRemoteApiRelayTarget,
} from "./desktopApiKeyRelay.js";

const base = "http://model.fixture.invalid/v1";
const protocol = "openai-chat-completions";

function provider(httpProxy: string, noProxy?: string): Provider {
  return {
    providerId: "fixture",
    config: parseProviderConfig({
      group: "standard-personal",
      access: {
        type: "api-key",
        apiKeys: [{ id: "allowed", apiKey: "fixture-upstream-key", enabled: true }],
      },
      api: { type: protocol, baseUrl: base, headers: { "x-fixture": "desktop" } },
      network: { mode: "custom", httpProxy, noProxy },
    }) as Provider["config"],
    models: [
      { modelId: "model", config: { enabled: true } as Provider["models"][number]["config"] },
    ],
  };
}

test("desktop routing reaches the real loopback proxy once, keeping credentials and endpoint under Desktop control", async (t) => {
  const calls: Array<{
    path: string | undefined;
    authorization: string | undefined;
    source: string | string[] | undefined;
  }> = [];
  const proxy = createServer((req, res) => {
    calls.push({
      path: req.url,
      authorization: req.headers.authorization,
      source: req.headers["x-fixture"],
    });
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end("data: fixture\n\n");
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  const address = proxy.address();
  assert.ok(address && typeof address !== "string");
  const httpProxy = `http://127.0.0.1:${address.port}`;
  const configured = provider(httpProxy);
  const relay = createDesktopApiKeyRelay({
    readProvider: async (id) => (id === "fixture" ? configured : undefined),
    readDefaultNetwork: async () => ({}),
    async send(settings, url, init) {
      const transport = createHostApiNetworkTransport(async () => settings);
      t.after(() => transport.disposeAndWait());
      return transport.fetch(url, init);
    },
  });
  const remote = await prepareRemoteApiRelayTarget({
    provider: configured,
    modelId: "model",
    configuredNetwork: configured.config.network,
    readDefaultNetwork: async () => ({}),
    refused: async (socket) => socket.port === address.port,
  });
  assert.ok(remote);
  assert.equal(await relay.canRoute(remote), true);
  assert.equal(
    await relay.canRoute({ ...remote, endpointKey: endpointKey("http://wrong.invalid/v1") }),
    false,
  );
  assert.equal(await relay.canRoute({ ...remote, modelId: "other-model" }), false);
  const body = () =>
    new Request("https://relay.invalid", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "model" }),
    });
  await assert.rejects(relay.send(remote, body(), "wrong-key"), /API Key unavailable/u);
  const response = await relay.send(remote, body(), "allowed");
  assert.equal(await response.text(), "data: fixture\n\n");
  assert.deepEqual(calls, [
    {
      path: base + "/chat/completions",
      authorization: "Bearer fixture-upstream-key",
      source: "desktop",
    },
  ]);
});

test("a remotely configured route takes precedence unless its matching legacy loopback is refused", async () => {
  const configured = provider("http://127.0.0.1:7897");
  const inputs = {
    provider: configured,
    modelId: "model",
    readDefaultNetwork: async () => ({}),
  };
  const unexpectedProbe = async () => {
    assert.fail("set network bypasses the TCP preflight");
  };
  assert.equal(
    await prepareRemoteApiRelayTarget({
      ...inputs,
      configuredNetwork: { mode: "direct" },
      refused: unexpectedProbe,
    }),
    undefined,
  );
  assert.ok(
    await prepareRemoteApiRelayTarget({
      ...inputs,
      configuredNetwork: { mode: "default" },
      refused: unexpectedProbe,
    }),
  );
  assert.equal(
    await prepareRemoteApiRelayTarget({
      ...inputs,
      configuredNetwork: { mode: "default" },
      readDefaultNetwork: async () => ({ httpProxy: "http://elsewhere.invalid:7897" }),
      refused: unexpectedProbe,
    }),
    undefined,
  );
  assert.equal(
    await prepareRemoteApiRelayTarget({
      ...inputs,
      configuredNetwork: configured.config.network,
      refused: async () => false,
    }),
    undefined,
  );
  const bypass = provider("http://127.0.0.1:7897", "model.fixture.invalid");
  assert.equal(
    await prepareRemoteApiRelayTarget({
      ...inputs,
      provider: bypass,
      configuredNetwork: bypass.config.network,
      refused: unexpectedProbe,
    }),
    undefined,
  );
  const target = await prepareRemoteApiRelayTarget({ ...inputs, configuredNetwork: undefined });
  assert.ok(target);
  const desktop = createDesktopApiKeyRelay({
    readProvider: async () => bypass,
    readDefaultNetwork: async () => ({}),
    send: async () => assert.fail("no model call expected"),
  });
  assert.equal(await desktop.canRoute(target), false);
});
