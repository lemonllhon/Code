import assert from "node:assert/strict";
import test from "node:test";
import { channel } from "node:diagnostics_channel";
import { createServer } from "node:http";
import { once } from "node:events";
import { createProviderNetworkObservation, type ProviderNetworkMilestone } from "./network.js";
import { createHostApiNetworkTransport } from "./network-transport.js";

test("CONNECT, unrelated IDs and late sends cannot be attributed to an observation", async () => {
  const events: ProviderNetworkMilestone[] = [];
  const scope = createProviderNetworkObservation("fixture-isolated", (event) => events.push(event));
  const connect = { method: "CONNECT", headers: ["x-request-id", "fixture-isolated"] };
  const foreign = { method: "POST", headers: ["x-request-id", "unrelated"] };
  const late = { method: "POST", headers: ["x-request-id", "fixture-isolated"] };
  const created = channel("undici:request:create"),
    sending = channel("undici:client:sendHeaders");
  const transport = createHostApiNetworkTransport(async () => ({}), {
    fetch: async () => {
      for (const request of [connect, foreign]) {
        created.publish({ request });
        sending.publish({ request });
      }
      created.publish({ request: late });
      return new Response("fixture");
    },
  });
  try {
    await scope.run(() => transport.fetch("https://fixture.invalid"));
    scope.finish();
    sending.publish({ request: late });
    assert.deepEqual(events, ["network_prepare", "transport_dispatch"]);
  } finally {
    scope.finish();
    await transport.disposeAndWait();
  }
});

test("H1 sends correlate concurrent requests and release diagnostic listeners", async () => {
  const send = channel("undici:client:sendHeaders");
  const before = send.hasSubscribers;
  const server = createServer((req, res) => {
    req.resume();
    res.end("fixture");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const transport = createHostApiNetworkTransport(async () => ({}));
  const records: ProviderNetworkMilestone[][] = [[], []];
  const scopes = records.map((events, i) =>
    createProviderNetworkObservation(`fixture-${i}`, (event) => events.push(event)),
  );
  try {
    await Promise.all(
      scopes.map((scope, i) =>
        scope.run(async () => {
          const response = await transport.fetch(`http://127.0.0.1:${address.port}`, {
            method: "POST",
            body: "{}",
            headers: { "x-request-id": `fixture-${i}` },
          });
          assert.equal(await response.text(), "fixture");
        }),
      ),
    );
    for (const events of records)
      assert.deepEqual(events, ["network_prepare", "transport_dispatch", "http_send"]);
    await (await transport.fetch(`http://127.0.0.1:${address.port}`)).text();
    for (const events of records) assert.equal(events.length, 3);
  } finally {
    scopes.forEach((scope) => {
      scope.finish();
      scope.finish();
    });
    await transport.disposeAndWait();
    server.close();
  }
  assert.equal(send.hasSubscribers, before);
});

test("observer exceptions and mock transports cannot change results or invent a send", async () => {
  const events: ProviderNetworkMilestone[] = [];
  const scope = createProviderNetworkObservation("fixture-mock", (event) => {
    events.push(event);
    throw new Error("observer");
  });
  const transport = createHostApiNetworkTransport(async () => ({}), {
    fetch: async () => new Response("fixture"),
  });
  try {
    assert.equal(
      await scope.run(async () => (await transport.fetch("https://fixture.invalid")).text()),
      "fixture",
    );
    assert.deepEqual(events, ["network_prepare", "transport_dispatch"]);
  } finally {
    scope.finish();
    await transport.disposeAndWait();
  }
});

test("preparation cancellation preserves the original failure and has no dispatch/send", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel fixture");
  const events: ProviderNetworkMilestone[] = [];
  const scope = createProviderNetworkObservation("fixture-cancel", (event) => events.push(event));
  const transport = createHostApiNetworkTransport(async () => {
    controller.abort(reason);
    throw reason;
  });
  try {
    await assert.rejects(
      scope.run(() => transport.fetch("https://fixture.invalid", { signal: controller.signal })),
      (e) => e === reason,
    );
    assert.deepEqual(events, ["network_prepare"]);
  } finally {
    scope.finish();
    await transport.disposeAndWait();
  }
});
