import assert from "node:assert/strict";
import test from "node:test";
import { account, fixture } from "./backport-test-support.js";
import { completeConnectReply, loadPatchedVendor } from "./vendor-test-support.js";
import type { AuthGrant } from "../driver.js";

const user = { role: "user", content: "fixture" };
const qoderGrant: AuthGrant = {
  type: "oauth",
  access: "fixture",
  refresh: "fixture",
  uid: "fixture-user",
  machineId: "fixture-machine",
  expires: Date.now() + 3600000,
};
for (const channel of ["qoder", "qoder-cn"])
  test(`${channel} bundled request preserves Host cache affinity without exposing session or repeating POST`, async (t) => {
    const { _internal: m } = await loadPatchedVendor("qoder/index.mjs");
    const f = await fixture(t, channel, ({ path }) =>
      path.includes("/model/list")
        ? { json: { chat: [{ key: "fixture", enable: true, max_input_tokens: 64000 }] } }
        : {
            status: 400,
            json: {
              message: "Error in upstream response: Invalid schema for function 'Git': type null",
            },
          },
    );
    const a = account(qoderGrant);
    const model = (await f.driver.models(a.context))[0]!;
    const sent = [];
    const identities = [
      ["fixture-workspace-a", null, "fixture-session"],
      ["fixture-workspace-a", null, "fixture-session"],
      ["fixture-workspace-b", null, "fixture-session"],
      ["fixture-workspace-a", "fixture-remote-a", "fixture-session"],
      ["fixture-workspace-a", "fixture-remote-b", "fixture-session"],
    ];
    for (const identity of identities) {
      const response = await f.driver.fetch(
        new Request(model.baseURL + "/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model: model.id,
            stream: true,
            prompt_cache_key: "untrusted-body-key",
            messages: [user],
          }),
        }),
        { ...a.context, requestSessionKey: JSON.stringify(identity) },
      );
      assert.equal(response.status, 400);
      assert.match(await response.text(), /Invalid schema/);
      const wire = f.calls.filter((x) => !x.path.includes("/model/list")).at(-1)!;
      assert.equal(wire.headers["x-lcode-session-id"], undefined);
      const decoded = m.decodeBody(wire.body);
      assert.doesNotMatch(
        decoded,
        /fixture-session|fixture-workspace|fixture-remote|untrusted-body-key/,
      );
      sent.push(JSON.parse(decoded));
    }
    assert.equal(sent[0].session_id, sent[1].session_id);
    assert.notEqual(sent[0].session_id, sent[2].session_id);
    assert.equal(new Set(sent.map((x) => x.session_id)).size, 4);
    assert.notEqual(sent[0].request_id, sent[1].request_id);
    assert.equal(sent[0].messages.at(-1).content.at(-1).cache_control.type, "ephemeral");
    assert.equal(f.calls.filter((x) => !x.path.includes("/model/list")).length, identities.length);
    assert.equal(a.writes.length, 0);
  });

for (const stream of [false, true])
  test(`Devin bundled usage-only fails before success (${stream}) with exactly one POST`, async (t) => {
    const { _internal: m } = await loadPatchedVendor("devin/index.mjs");
    const raw = m.frame(new m.PB().bytes(7, new m.PB().varint(2, 100).varint(3, 2).done()).done());
    const f = await fixture(t, "devin", () => ({
      headers: { "content-type": "application/connect+proto" },
      bytes: completeConnectReply(raw),
    }));
    const a = account({ type: "api", key: "fixture-key" });
    const model = (await f.driver.models(a.context)).find((item) => item.id === "swe-2")!;
    const response = await f.driver.fetch(
      new Request(model.baseURL + "/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "swe-2", stream, messages: [user] }),
      }),
      a.context,
    );
    assert.equal(response.status, 502);
    assert.match(await response.text(), /empty reply/);
    assert.equal(f.calls.filter((x) => x.path.includes("GetChatMessage")).length, 1);
    assert.equal(a.writes.length, 0);
  });

for (const channel of ["qoder", "qoder-cn", "qoder-team"]) {
  test(`${channel} keeps daily refusal as quota after a single dispatch and uses only that account's credit preference`, async (t) => {
    const f = await fixture(t, channel, ({ path }) =>
      path.includes("/model/list")
        ? { json: { chat: [{ key: "fixture", enable: true, max_input_tokens: 64000 }] } }
        : { status: 403, json: { code: 145, message: "Daily allowance exhausted" } },
    );
    for (const preference of [undefined, true, false]) {
      const a = account({ ...qoderGrant, qoderPaidCredits: preference });
      const model = (await f.driver.models(a.context))[0]!;
      const previous = f.calls.length;
      const response = await f.driver.fetch(
        new Request(model.baseURL + "/chat/completions", {
          method: "POST",
          body: JSON.stringify({ model: model.id, messages: [user], stream: false }),
        }),
        a.context,
      );
      assert.equal(response.status, 429, await response.text());
      assert.equal(response.headers.has("x-lcode-qoder-allowance"), false);
      const inference = f.calls.slice(previous).filter((c) => !c.path.includes("/model/list"));
      assert.equal(inference.length, 1);
      assert.equal(
        inference[0]!.headers["cosy-paid-confirmed"],
        channel !== "qoder-team" && preference === true ? "true" : undefined,
      );
      assert.equal(a.writes.length, 0);
    }
  });
}

for (const channel of ["minimax-code", "minimax-code-global"]) {
  test(`${channel} reads reset cards and separates gifted from purchased credits in its bundled quota`, async (t) => {
    const now = Date.now(),
      next = now + 86400000;
    const f = await fixture(t, channel, ({ path }) => {
      const endpoint = path.split("?")[0];
      if (endpoint?.endsWith("/get_user_extra_info"))
        return {
          json: {
            statusInfo: { code: 0 },
            data: {
              workspaces: [
                {
                  workspace_id: 7,
                  workspace_type: 0,
                  op_group_id: "fixture-group",
                  opcredit_balance: "50",
                },
              ],
            },
          },
        };
      if (endpoint?.endsWith("/get_membership_info"))
        return {
          json: {
            statusInfo: { code: 0 },
            data: { has_token_plan: true, token_plan_tier: "Plus", token_plan_expires_at: next },
          },
        };
      if (endpoint?.endsWith("/remains_percent"))
        return {
          json: {
            base_resp: { status_code: 0 },
            model_remains: [
              {
                model_name: "general",
                current_interval_status: 2,
                current_interval_used_percent: "100%",
                current_interval_total_percent: "100%",
                current_weekly_status: 1,
                current_weekly_used_percent: "40%",
                current_weekly_total_percent: "100%",
              },
            ],
          },
        };
      if (endpoint?.endsWith("/reset_card/list"))
        return {
          json: {
            base_resp: { status_code: 0 },
            total: 1,
            cards: [
              {
                card_id: "fixture",
                expire_time: next,
                source_type: "campaign",
                out_biz_no: "fixture-reset",
              },
            ],
          },
        };
      if (endpoint?.endsWith("/credit/details"))
        return {
          json: {
            base_resp: { status_code: 0 },
            total_count: 2,
            details: [
              { credit_type: 2, granted_amount: 6, remaining_amount: 4, expire_at_ms: next },
              { credit_type: 1, granted_amount: 30, remaining_amount: 25, expire_at_ms: next },
            ],
          },
        };
      return { json: { base_resp: { status_code: 1033 } } };
    });
    const a = account({
      type: "oauth",
      access: "fixture",
      refresh: "fixture",
      expires: next,
      realUserID: "fixture-user",
    });
    const quota = (await f.driver.quota!(a.context)) as {
      windows: { name: string; remaining?: number; kind?: string; used?: number }[];
      resets?: { count: number };
    };
    assert.equal(quota.resets?.count, 1);
    assert.equal(quota.windows.find((w) => w.name === "Check-in credits")?.remaining, 4);
    assert.ok(quota.windows.some((w) => w.used === 100 && w.kind !== "informational"));
    assert.ok(
      !f.calls.some((c) => c.path.includes("/reset_card/use") || c.path.includes("/signin/claim")),
    );
  });
}
