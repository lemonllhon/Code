import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import {
  mintBrokerSocketPath,
  probeHelperHealth,
  serializeResponse,
  okResponse,
} from "./broker.js";

test("authenticated broker_info retains optional version and feature names without trusting arbitrary fields", async (t) => {
  const socketPath = mintBrokerSocketPath();
  let response;
  const server = createServer((socket) => {
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", (part) => {
      raw += part;
      if (!raw.endsWith("\n")) return;
      const request = JSON.parse(raw);
      assert.equal(request.method, "broker_info");
      assert.equal(request.generation, 4);
      socket.end(serializeResponse(okResponse(response, { id: request.id })));
    });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const probe = () =>
    probeHelperHealth(socketPath, { capability: "t".repeat(64), generation: 4, timeoutMs: 800 });
  const base = { bundleId: null, pid: 42 };
  response = base;
  assert.deepEqual(await probe(), base);
  response = {
    ...base,
    helperVersion: "1.0.8",
    features: ["interrupt", "inputProbe", "inputProbe", "future"],
    privateInfo: "secret",
  };
  assert.deepEqual(await probe(), {
    ...base,
    helperVersion: "1.0.8",
    features: ["interrupt", "inputProbe", "future"],
  });
  response = { ...base, helperVersion: "untrusted", features: ["interrupt", {}] };
  assert.deepEqual(await probe(), base);
});
