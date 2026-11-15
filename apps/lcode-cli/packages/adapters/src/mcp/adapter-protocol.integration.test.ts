import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { createMcpAdapter } from "./index.js";

test(
  "a configured HTTP version probe can negotiate beyond the old five-second limit",
  { timeout: 20_000 },
  async (t) => {
    const methods: string[] = [];
    let probeCompleted = false;
    let initializedAfterProbe = false;
    const server = createServer(async (request, response) => {
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { id, method } = JSON.parse(Buffer.concat(chunks).toString());
      methods.push(method);
      if (id === undefined) {
        response.writeHead(202).end();
        return;
      }
      // 固定 5 秒会在服务端完成探测前终止协商；真实 HTTP 链路验证配置已传到 SDK。
      if (method === "server/discover") {
        await setTimeout(5_200);
        probeCompleted = true;
      }
      if (method === "initialize") initializedAfterProbe = probeCompleted;
      const result =
        method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "fixture", version: "1" },
            }
          : method === "tools/list"
            ? { tools: [] }
            : undefined;
      response.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }),
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const adapter = createMcpAdapter();
    t.after(() => adapter.close());
    const status = await adapter.connectServer("fixture", {
      type: "http",
      url: `http://127.0.0.1:${address.port}/mcp`,
      startupTimeoutMs: 16_000,
      versionProbeTimeoutMs: 7_000,
    });
    assert.equal(status.status, "connected", status.error);
    assert.equal(
      initializedAfterProbe,
      true,
      "must await the slow discovery response before legacy initialization",
    );
    assert.deepEqual(
      methods.filter((method) => method !== "notifications/initialized"),
      ["server/discover", "initialize", "tools/list"],
    );
  },
);
