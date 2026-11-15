import assert from "node:assert/strict";
import test from "node:test";
import { lcodeProtocolMcpServerSchema } from "@lcode/shared";
import { LCodeConfigFileSchema } from "./schema.js";

test("all MCP transports accept an optional positive integer version probe timeout", () => {
  for (const transport of [
    { type: "stdio", command: "fixture" },
    { type: "http", url: "https://fixture.test/mcp" },
    { type: "sse", url: "https://fixture.test/sse" },
  ]) {
    for (const value of [undefined, 1, 20_000, 0, -1, 1.5, "20000", null, Infinity]) {
      const server = {
        ...transport,
        ...(value === undefined ? {} : { versionProbeTimeoutMs: value }),
      };
      const valid =
        value === undefined || (typeof value === "number" && Number.isInteger(value) && value > 0);
      assert.equal(
        LCodeConfigFileSchema.safeParse({ mcp: { servers: { fixture: server } } }).success,
        valid,
      );
      const wire =
        transport.type === "stdio"
          ? { name: "fixture", command: "fixture", args: [], env: [] }
          : { name: "fixture", type: transport.type, url: transport.url, headers: [] };
      assert.equal(
        lcodeProtocolMcpServerSchema.safeParse({
          ...wire,
          ...(value === undefined ? {} : { versionProbeTimeoutMs: value }),
        }).success,
        valid,
      );
    }
  }
});
