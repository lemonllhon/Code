import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import { listenFree, startOnFreePort, startOnPort } from "./free-port.mjs";
import { findWildcardLoopbackBindsInSource } from "./loopback-bind-guard.mjs";

test("R12: listenFree binds 127.0.0.1:0 directly and rejects a neighbour binding the same port", async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  const port = await listenFree(server);
  t.after(() => new Promise((resolve) => server.close(() => resolve(undefined))));
  assert.ok(port > 0);

  // A neighbour attempting to bind 127.0.0.1:<port> must fail with EADDRINUSE while our server keeps answering.
  const neighbour = net.createServer();
  await assert.rejects(
    new Promise((resolve, reject) => {
      neighbour.once("error", reject);
      neighbour.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolve(undefined));
    }),
    (error) => error?.code === "EADDRINUSE",
  );
  neighbour.close();

  const response = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("R12: startOnFreePort retries EADDRINUSE across fresh ports and startOnPort retries a released port", async () => {
  let seen = 0;
  const started = await startOnFreePort(async (port) => {
    seen += 1;
    if (seen < 3) {
      throw Object.assign(new Error("busy"), { code: "EADDRINUSE" });
    }
    return `bound:${port}`;
  });
  assert.equal(seen, 3);
  assert.equal(started.value, `bound:${started.port}`);

  let fixedAttempts = 0;
  const rebound = await startOnPort(
    45_123,
    async (port) => {
      fixedAttempts += 1;
      if (fixedAttempts === 1) {
        throw Object.assign(new Error("still closing"), { code: "EADDRINUSE" });
      }
      return port;
    },
    { waitMs: 5 },
  );
  assert.equal(fixedAttempts, 2);
  assert.equal(rebound.port, 45_123);
});

test("R12: loopback-bind-guard flags wildcard :0 binds and allows explicit 127.0.0.1 binds", () => {
  const unsafe = `
    server.listen(0);
    server.listen(0, () => {});
    server.listen({ port: 0 });
    Bun.serve({ port: 0, fetch() {} });
  `;
  assert.equal(findWildcardLoopbackBindsInSource(unsafe, "bad.test.ts").length, 4);

  const safe = `
    // server.listen(0) in comment is ignored
    server.listen(0, "127.0.0.1");
    server.listen({ port: 0, host: "127.0.0.1" });
    Bun.serve({ port: 0, hostname: "127.0.0.1", fetch() {} });
  `;
  assert.deepEqual(findWildcardLoopbackBindsInSource(safe, "good.test.ts"), []);
});
