import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createPluginAuthFixtureDriver } from "../packages/provider-node/src/provider-auth/plugins.ts";

export function quotaGrant(channel) {
  if (channel === "factory") return { type: "api", key: "fk-fixture" };
  if (["cline", "devin"].includes(channel)) return { type: "api", key: "fixture-only" };
  if (["zai", "bigmodel"].includes(channel))
    return { type: "api", key: "fixture-only", metadata: { site: channel } };
  if (channel === "cursor")
    return {
      type: "oauth",
      access: `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString("base64url")}.fixture`,
      refresh: "",
      expires: 0,
    };
  return {
    type: "oauth",
    access: "fixture-only",
    refresh: "fixture-only",
    expires: Date.parse("2100-01-01T00:00:00Z"),
    ...(channel === "kiro"
      ? {
          profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/test",
          method: "social",
        }
      : {}),
  };
}

/** Root integration assembly connects the actual embedded plugin to the existing Host fixture. */
export async function pluginQuotaFixture(t, channel, route, grant = quotaGrant(channel)) {
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = { path: request.url, body: Buffer.concat(chunks), headers: request.headers };
    calls.push(call);
    const reply = (await route(call)) ?? { status: 404, json: {} };
    response.writeHead(reply.status ?? 200, {
      "content-type": reply.bytes ? "application/proto" : "application/json",
      ...reply.headers,
    });
    response.end(reply.bytes ?? JSON.stringify(reply.json ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const driver = createPluginAuthFixtureDriver(
    channel,
    `http://127.0.0.1:${server.address().port}`,
  );
  assert.ok(driver?.quota);
  t.after(async () => {
    await driver.dispose?.();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    calls,
    models: () =>
      driver.models({
        read: async () => grant,
        write: async (next) => {
          grant = next;
        },
      }),
    fetch: (request) =>
      driver.fetch(request, {
        read: async () => grant,
        write: async (next) => {
          grant = next;
        },
      }),
    quota: (context) =>
      driver.quota({
        ...context,
        read: async () => grant,
        write: async (next) => {
          grant = next;
        },
      }),
  };
}

function variableInteger(value) {
  const bytes = [];
  do {
    const low = value & 127;
    value >>>= 7;
    bytes.push(low | (value ? 128 : 0));
  } while (value);
  return Buffer.from(bytes);
}
function protoBytes(field, body) {
  return Buffer.concat([variableInteger((field << 3) | 2), variableInteger(body.length), body]);
}
export function devinModelConfig(id, tier = 4) {
  const entry = Buffer.concat([
    protoBytes(22, Buffer.from(id)),
    variableInteger(24 << 3),
    variableInteger(tier),
  ]);
  return protoBytes(1, entry);
}
