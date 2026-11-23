import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { quickFixture } from "./aws-quick-test-support.js";

async function proxy(t: import("node:test").TestContext) {
  let connects = 0;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer();
  server.on("connect", (request, client, head) => {
    connects++;
    const target = new URL("http://" + request.url!);
    const upstream = createConnection({ host: target.hostname, port: Number(target.port) }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    sockets.add(upstream);
    client.on("close", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    upstream.on("close", () => {
      sockets.delete(upstream);
      client.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing proxy address");
  return { url: `http://127.0.0.1:${address.port}`, count: () => connects };
}

test(
  "Quick WS follows provider proxy hot updates, noProxy and explicit direct connection",
  { timeout: 15000 },
  async (t) => {
    const a = await proxy(t),
      b = await proxy(t);
    let network: { httpProxy?: string; noProxy?: string } = { httpProxy: a.url };
    const f = await quickFixture(t, { network: { resolveNetwork: async () => network } });
    const send = async () => {
      const response = await f.driver.fetch(
        f.request([{ role: "user", content: "answer" }]),
        f.context,
      );
      assert.equal(response.status, 200, await response.clone().text());
      await response.text();
    };
    await send();
    assert.equal(a.count(), 1);
    network = { httpProxy: b.url };
    await send();
    assert.equal(b.count(), 1);
    network = { httpProxy: a.url, noProxy: "127.0.0.1" };
    await send();
    assert.equal(a.count(), 1);
    network = {};
    await send();
    assert.equal(a.count() + b.count(), 2);
    await f.driver.dispose?.();
    assert.equal(f.turns.length, 4);
  },
);

test("Quick invalid proxy does not silently bypass and send a user message", async (t) => {
  const f = await quickFixture(t, {
    network: { resolveNetwork: async () => ({ httpProxy: "file:///invalid-proxy" }) },
  });
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "answer" }]),
    f.context,
  );
  assert.equal(response.status, 502);
  await response.text();
  assert.equal(f.turns.length, 0);
});
