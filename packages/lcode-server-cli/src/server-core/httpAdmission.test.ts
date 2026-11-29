import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { ServiceCollection } from "@lcode/services";
import { LCODE_RPC_HOST_CAPABILITY_HEADER, serverRemoteHostCapabilitySchema } from "@lcode/shared";
import WebSocket from "ws";
import { createCoreHttpServer } from "./http.js";

test("standalone Core accepts Web and verified Host connections and consumes tickets once", async (t) => {
  const hostSecret = randomBytes(32).toString("hex");
  const server = await createCoreHttpServer(new ServiceCollection(), { hostSecret });
  t.after(() => server.close());
  const base = `127.0.0.1:${server.port}`;
  const web = new WebSocket(`ws://${base}/ws`);
  await once(web, "open");
  web.close();
  const url = `http://${base}/api/rpc-host-capability`;
  assert.equal((await fetch(url, { method: "POST" })).status, 403);
  const issued = await fetch(url, {
    method: "POST",
    headers: { "x-lcode-host-proof": hostSecret },
  });
  assert.equal(issued.status, 200);
  const { capability } = serverRemoteHostCapabilitySchema.parse(await issued.json());
  const headers = { [LCODE_RPC_HOST_CAPABILITY_HEADER]: capability };
  const host = new WebSocket(`ws://${base}/ws/host`, { headers });
  await once(host, "open");
  host.close();
  assert.equal((await fetch(`http://${base}/ws/host`, { headers })).status, 401);
});
