import { parentPort, workerData } from "node:worker_threads";
import childProcess from "node:child_process";
import { trackWorkerResources } from "./worker-resources.mjs";

let bootNetwork;
let initialized = false;
const held = new Map();
const streams = new Map();
const credentials = new Map();
let tracking = false;
const snapshot = (message, grant) => ({
  epoch: workerData.epoch,
  network: bootNetwork,
  requestNetwork: message.network,
  grant,
});
const result = (message, value) =>
  parentPort.postMessage({ kind: "result", id: message.id, value });
parentPort.on("message", (message) => {
  if (message.kind === "fixture-crash") process.exit(2);
  if (message.kind === "fixture-tools") {
    parentPort.postMessage({
      kind: "tool-continuation",
      sessionScope: message.sessionScope,
      model: message.model,
      toolIds: message.toolIds,
    });
    return;
  }
  if (message.kind === "dispose") process.exit(0);
  if (message.kind === "fixture-release") {
    for (const call of held.values()) result(call, snapshot(call));
    held.clear();
    for (const [id, stream] of streams) {
      stream.released = true;
      if (stream.waiting) {
        parentPort.postMessage({ kind: "end", id });
        streams.delete(id);
      }
    }
    return;
  }
  if (message.kind === "credential-result") {
    const call = credentials.get(message.callId);
    if (call) {
      credentials.delete(message.callId);
      result(call, snapshot(call, message.value));
    }
    return;
  }
  if (message.kind === "cancel") {
    held.delete(message.id);
    streams.delete(message.id);
    return;
  }
  if (message.kind === "pull") {
    const stream = streams.get(message.id);
    if (!stream) return;
    if (!stream.sent) {
      stream.sent = true;
      parentPort.postMessage({
        kind: "chunk",
        id: message.id,
        bytes: new TextEncoder().encode(`epoch-${workerData.epoch}`),
      });
    } else if (stream.released) {
      parentPort.postMessage({ kind: "end", id: message.id });
      streams.delete(message.id);
    } else stream.waiting = true;
    return;
  }
  if (message.kind !== "call") return;
  if (!initialized) {
    initialized = true;
    bootNetwork = message.network;
  }
  if (message.operation === "fixtureToolLease") {
    parentPort.postMessage({
      kind: "tool-continuation",
      sessionScope: message.sessionScope,
      model: message.model,
      toolIds: message.toolIds,
    });
    result(message, snapshot(message));
    return;
  }
  if (message.operation === "fixtureHold") {
    held.set(message.id, message);
    return;
  }
  if (message.operation === "fixtureCliEnv") {
    if (!tracking) {
      tracking = true;
      trackWorkerResources({
        check() {},
        scopes: { getStore: () => ({ network: bootNetwork, controller: new AbortController() }) },
        children: new Set(),
        servers: new Set(),
        send: (value) => parentPort.postMessage(value),
      });
    }
    // 仅此隔离 Worker 注入陈旧环境，验证 CLI 不能重新继承已撤销的 Host 设置。
    process.env.NODE_EXTRA_CA_CERTS = "/fixture/stale-parent-ca.pem";
    process.env.node_extra_ca_certs = "/fixture/stale-lower-ca.pem";
    process.env.Https_Proxy = "http://stale-parent.test:8080";
    const child = childProcess.spawn(
      process.execPath,
      [
        "-e",
        `process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(https?_proxy|all_proxy|no_proxy|node_extra_ca_certs)$/i.test(key)))))`,
      ],
      { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.once("close", (code) => {
      if (code !== 0)
        parentPort.postMessage({
          kind: "error",
          id: message.id,
          error: { message: "fixture child failed" },
        });
      else result(message, { ...snapshot(message), env: JSON.parse(output) });
    });
    return;
  }
  if (message.operation === "fetch") {
    streams.set(message.id, { sent: false, released: false, waiting: false });
    parentPort.postMessage({ kind: "response", id: message.id, status: 200, headers: [] });
    return;
  }
  if (message.operation === "authorize") {
    result(message, { challengeId: 1, method: "auto", epoch: workerData.epoch });
    return;
  }
  if (message.operation === "complete") {
    if (message.hold) {
      parentPort.postMessage({ kind: "fixture-completing" });
      held.set(message.id, message);
      return;
    }
    result(message, { ...snapshot(message), rawChallenge: message.challengeId });
    return;
  }
  if (message.read) {
    credentials.set(message.id, message);
    parentPort.postMessage({
      kind: "credential",
      action: "read",
      callId: message.id,
      operationId: message.id,
    });
    return;
  }
  result(message, snapshot(message));
});
