import assert from "node:assert/strict";
import test from "node:test";
import { createNativeAuthDriver } from "../native.js";
import { createAuthDriver } from "../index.js";

test("Antigravity HTTP driver is removed while Gemini and renamed CLI remain available", async () => {
  let requests = 0;
  const driver = await createNativeAuthDriver("antigravity", async () => {
    requests++;
    throw new Error("unexpected network");
  });
  assert.equal(driver, null);
  assert.equal(requests, 0);
  await assert.rejects(createAuthDriver("antigravity"), /Unsupported authorization channel/);
  for (const channel of ["gemini", "antigravity-cli", "agy-cli"]) {
    const active = await createAuthDriver(channel);
    try {
      assert.ok((await active.methods()).length);
    } finally {
      await active.dispose?.();
    }
  }
});
