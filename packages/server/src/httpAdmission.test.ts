import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { ServiceCollection } from "@lcode/services";
import { serverRemoteHostCapabilitySchema, serverRemoteInfoSchema } from "@lcode/shared";
import { createHttpServer } from "./http.js";

test("listener admission and reported authentication match the configured Web and Host roles", async (t) => {
  const services = new ServiceCollection();
  assert.throws(() => createHttpServer(services, 0, { host: "0.0.0.0" }), /require/);
  const authToken = randomBytes(32).toString("hex") + "/+";
  const hostSecret = randomBytes(32).toString("hex");
  const server = createHttpServer(services, 0, { host: "127.0.0.1", authToken, hostSecret });
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(`${base}/api/server-info`)).status, 401);
  const query = new URLSearchParams({ token: authToken });
  const info = await fetch(`${base}/api/server-info?${query}`);
  assert.equal(serverRemoteInfoSchema.parse(await info.json()).authRequired, true);
  const cookie = info.headers.getSetCookie()[0]?.split(";")[0];
  assert.ok(cookie);
  assert.equal((await fetch(`${base}/api/server-info`, { headers: { cookie } })).status, 200);
  const ticketUrl = `${base}/api/rpc-host-capability?${query}`;
  assert.equal((await fetch(ticketUrl, { method: "POST" })).status, 403);
  const issued = await fetch(ticketUrl, {
    method: "POST",
    headers: { "x-lcode-host-proof": hostSecret },
  });
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get("cache-control"), "no-store");
  assert.ok(serverRemoteHostCapabilitySchema.parse(await issued.json()).capability);
});
