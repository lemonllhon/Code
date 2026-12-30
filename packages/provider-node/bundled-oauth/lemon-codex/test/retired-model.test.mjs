import test from "node:test";
import assert from "node:assert/strict";
import { ASB_BASE_URL } from "../lib/constants.mjs";
import { fixture } from "./thread-fixture.mjs";

const retired = "gpt-6.3-astra";
const context = { connectionId: "test" };

test("retired model is excluded without hiding other Astra models", async (t) => {
  const other = "gpt-6.3-astra-fast";
  const values = [{ id: retired }, { id: other }];
  const { driver } = fixture(t, () => ({ data: { values } }));
  const response = await driver.fetch(new Request(ASB_BASE_URL + "/v1/models"), context);
  const { data } = await response.json();
  assert.ok(data.some((m) => m.id === other));
  assert.ok(!data.some((m) => m.id === retired));
  values.pop();
  assert.deepEqual(await driver.modelCatalog(context), { models: [], fallback: false });
});

test("stale requests for the retired model do not reach the upstream", async (t) => {
  const { driver, requests } = fixture(t, () => undefined);
  for (const [path, model, headers] of [
    ["responses", retired],
    ["images/generations", retired],
    ["images/generations", "fixture-image", { "x-codex-image-backend": retired }],
  ]) {
    const req = new Request(ASB_BASE_URL + "/v1/" + path, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, input: "hello", prompt: "hello" }),
    });
    const res = await driver.fetch(req, context);
    assert.equal((await res.json()).error?.code, "model_not_found");
    assert.equal(res.status, 404);
  }
  assert.deepEqual(requests, []);
});
