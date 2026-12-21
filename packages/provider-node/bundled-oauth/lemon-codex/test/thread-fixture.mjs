import { createDriver } from "../index.mjs";
import { ASB_BASE_URL } from "../lib/constants.mjs";

export const notification = (type, params) => ({
  result: { notification: { [type]: { params } } },
});
export const complete = [
  notification("itemAgentMessageDelta", { delta: "answer", turnId: "turn" }),
  notification("turnCompleted", { turn: { id: "turn", status: "TURN_STATUS_COMPLETED" } }),
];
const tools = [
  { type: "function", name: "weather", parameters: { type: "object", properties: {} } },
];
export const history = [
  { role: "user", content: "first" },
  { role: "assistant", content: "answer" },
  { role: "user", content: "next" },
];
export const calls = ["a", "b"].map((callId) => ({
  result: {
    serverRequest: {
      itemToolCall: {
        id: { string: `req-${callId}` },
        params: { callId, turnId: "turn", tool: "weather", arguments: "{}" },
      },
    },
  },
}));
export const outputs = ["a", "b"].map((call_id) => ({
  type: "function_call_output",
  call_id,
  output: "sun",
}));

export function fixture(t, intercept, driverOpts = {}) {
  const requests = [];
  let threads = 0;
  const driver = createDriver({
    oauth: { codex: { fresh: async () => ({ access: "fixture" }) } },
    ...driverOpts,
    async fetch(_, init) {
      const { method, request } = JSON.parse(init.body);
      const op = method.split("/").at(-1);
      requests.push({ op, request });
      const custom = await intercept(op, request);
      if (custom instanceof Response) return custom;
      if (op === "Prewarm") return Response.json({ thread: { id: `t-${++threads}` } });
      if (op === "AddUserMessage") return Response.json({ turn: { id: "turn" } });
      if (op === "Attach") {
        return new Response((custom ?? complete).map((e) => JSON.stringify(e) + "\n").join(""), {
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      return Response.json(custom ?? {});
    },
  });
  t.after(() => driver.dispose());
  return {
    driver,
    requests,
    send: (input, extra = {}, context = {}) =>
      driver.fetch(
        new Request(`${ASB_BASE_URL}/v1/responses`, {
          method: "POST",
          body: JSON.stringify({ model: "test-model", tools, input, ...extra }),
        }),
        { connectionId: "test", requestSessionKey: "session", ...context },
      ),
  };
}
