import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalOAuthDriver } from "./index.js";

test("local OAuth adapter restricts delegated methods and closes plugin capabilities", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "oauth #"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "driver.mjs");
  await writeFile(
    path,
    `export function createDriver({oauth}){
   return {routingSingleAttempt:true, methods:oauth.codex.methods, authorize:oauth.codex.authorize,
     models:async()=>[],fetch:async()=>new Response(),dispose(){}};
 }`,
  );
  const driver = await createLocalOAuthDriver(path);
  assert.deepEqual(
    (await driver.methods()).map((m) => m.id),
    ["browser", "device"],
  );
  await assert.rejects(driver.authorize("local", {}, new AbortController().signal));
  await Promise.all([driver.dispose?.(), driver.dispose?.()]);
  await assert.rejects(driver.methods(), /disposed/);
});
