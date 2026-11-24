import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { WebSocketServer, type WebSocket } from "ws";
import type { TestContext } from "node:test";
import { createPluginAuthFixtureDriver } from "../plugins.js";
import { quickGrant } from "./aws-quick-session.mjs";
import type { AuthDriverContext, AuthDriverNetworkOptions } from "../driver.js";

export const tenant = "https://cell001.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev";
export function fixtureSession(email = "fixture@example.test") {
  return {
    tenant_url: tenant,
    ws_host: new URL(tenant).host,
    jwt: "fixture-token",
    usable_until: Date.now() / 1000 + 3600,
    email,
    aws_account_id: "fixture-account",
    tokens: { refresh_token: "fixture-refresh" },
    client: {
      client_id: "fixture-client",
      client_secret: "fixture-secret",
      issuer_url: "https://oidc.us-east-1.amazonaws.com",
      idc_region: "us-east-1",
    },
    user_info: { email, aws_account_id: "fixture-account" },
  };
}
export interface Payload {
  thread_id: string;
  text: string;
  [key: string]: unknown;
}
export interface Event {
  type: string;
  payload?: Record<string, unknown>;
  thread_id?: string;
  code?: string;
}
export interface QuickReply {
  choices: {
    message: {
      role: string;
      content: string;
      tool_calls?: { id: string; function: { name: string; arguments: string } }[];
    };
    finish_reason: string;
  }[];
  usage: { prompt_tokens: number; completion_tokens: number };
}
export function encodeEvent(event: Event) {
  const fields = {
    ":message-type": "event",
    ":event-type": "rawOutputEvent",
    ":content-type": "application/json",
  };
  const headers = Buffer.concat(
    Object.entries(fields).map(([name, value]) => {
      const n = Buffer.from(name),
        v = Buffer.from(value),
        h = Buffer.alloc(4 + n.length + v.length);
      h[0] = n.length;
      n.copy(h, 1);
      h[1 + n.length] = 7;
      h.writeUInt16BE(v.length, 2 + n.length);
      v.copy(h, 4 + n.length);
      return h;
    }),
  );
  const body = Buffer.from(
    JSON.stringify({ payload: Buffer.from(JSON.stringify(event)).toString("base64") }),
  );
  const frame = Buffer.alloc(16 + headers.length + body.length);
  frame.writeUInt32BE(frame.length, 0);
  frame.writeUInt32BE(headers.length, 4);
  headers.copy(frame, 12);
  body.copy(frame, 12 + headers.length);
  return frame;
}

export async function quickFixture(
  t: TestContext,
  options: {
    reply?: (payload: Payload, socket: WebSocket) => Event[];
    http?: (
      request: IncomingMessage,
      response: ServerResponse,
      body: string,
    ) => boolean | Promise<boolean>;
    network?: AuthDriverNetworkOptions;
    ack?: boolean;
  } = {},
) {
  const requests: { url: string; body: string }[] = [],
    turns: Payload[] = [],
    packets: { type: string; payload: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part.toString();
    requests.push({ url: request.url!, body });
    if (await options.http?.(request, response, body)) return;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        eventResponse: {
          getAvailableEntitlementUnitsResponse: {
            entitlements: [
              {
                unitType: "AUTOMATION_AGENT_HOUR_UNIT",
                numMinsAvailable: 30,
                numMinsProvisioned: 60,
              },
              {
                unitType: "RESEARCH_AGENT_HOUR_UNIT",
                numMinsAvailable: 30,
                numMinsProvisioned: 60,
              },
              { unitType: "UNKNOWN_UNIT" },
            ],
            subscriptionMetadata: { subscriptionType: "QUICK_LITE_FREE_TRIAL" },
          },
        },
      }),
    );
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) =>
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request)),
  );
  wss.on("connection", (socket) =>
    socket.on("message", (raw) => {
      const envelope = JSON.parse(raw.toString());
      const packet = JSON.parse(Buffer.from(envelope.payload.payload, "base64").toString());
      packets.push(packet);
      if (packet.type === "session_connect") {
        if (options.ack !== false) socket.send(encodeEvent({ type: "session_established" }));
        return;
      }
      if (packet.type !== "user_message") return;
      const payload = packet.payload as Payload;
      turns.push(payload);
      const events = options.reply?.(payload, socket) ?? [
        { type: "text_delta", payload: { delta: "fixture answer" } },
        {
          type: "turn_usage",
          payload: { input_tokens: 10, cache_read_tokens: 5, output_tokens: 2 },
        },
        { type: "message_complete", payload: { continuation_expected: false } },
      ];
      for (const event of events)
        socket.send(encodeEvent({ ...event, thread_id: payload.thread_id }));
    }),
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  const origin = `http://127.0.0.1:${address.port}`;
  const driver = createPluginAuthFixtureDriver(
    "aws-quick",
    origin,
    undefined,
    undefined,
    options.network,
  )!;
  let grant = quickGrant(fixtureSession());
  const context: AuthDriverContext = {
    routingSingleAttempt: true,
    requestSessionKey: "workspace/remote/session",
    read: async () => grant,
    write: async (next) => {
      grant = next as typeof grant;
    },
  };
  t.after(async () => {
    await driver.dispose?.();
    for (const socket of wss.clients) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    driver,
    context,
    turns,
    packets,
    requests,
    wss,
    origin,
    readGrant: () => grant,
    request: (messages: unknown[], extra = {}) =>
      new Request("https://quick.aws.com/lcode-aws-quick/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-magpie-session": "forged",
          "x-lcode-session-id": "forged",
          "x-lcode-quick-scope": "forged",
        },
        body: JSON.stringify({ model: "smart", messages, stream: false, ...extra }),
      }),
  };
}
