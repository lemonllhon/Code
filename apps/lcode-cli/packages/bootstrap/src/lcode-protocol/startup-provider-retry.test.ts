import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { mkdtemp, mkdir, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { withFileLock } from "@lcode/shared/node";
import { LCODE_FILE_LOCK_TIMEOUT_ERROR_CODE } from "@lcode/shared";
import { retryProviderRegistryStartup } from "./startup-provider-retry.js";

function contention(path = join("profile", "provider-mutation-barrier")) {
  return Object.assign(new Error("busy"), { code: LCODE_FILE_LOCK_TIMEOUT_ERROR_CODE, path });
}

test("retries only the provider barrier after a full failed acquisition", async () => {
  let attempts = 0;
  let observed = 0;
  const create = async () => {
    if (++attempts === 1) throw contention();
    return "ready";
  };
  assert.equal(await retryProviderRegistryStartup(create, undefined, () => observed++), "ready");
  assert.equal(attempts, 2);
  assert.equal(observed, 1);
});

test("real filesystem contention recovers after the original owner releases", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "lcode-provider-startup-"));
  const path = join(profile, "provider-mutation-barrier");
  const lock = path + ".lock";
  const owner = join(lock, "owner-fixture.json");
  t.after(async () => {
    await unlink(owner).catch(() => {});
    await rmdir(lock).catch(() => {});
    await rmdir(profile);
  });
  await mkdir(lock);
  await writeFile(owner, JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
  let released: Promise<void> | undefined;
  const ready = await retryProviderRegistryStartup(
    async () => {
      await released;
      return withFileLock(path, async () => "ready", { lockMaxWaitMs: 30, lockRetryDelaysMs: [2] });
    },
    undefined,
    () => {
      released = unlink(owner).then(() => rmdir(lock));
    },
  );
  assert.equal(ready, "ready");
  assert.ok(released);
});

test("persistent contention, unrelated lock failure and shutdown stop retries", async () => {
  const abort = new AbortController();
  for (const [error, signal, expected] of [
    [contention(), undefined, 2],
    [contention("other"), undefined, 1],
    [contention(), abort.signal, 1],
  ] as const) {
    let attempts = 0;
    await assert.rejects(
      retryProviderRegistryStartup(
        async () => {
          attempts++;
          if (signal) abort.abort(error);
          throw error;
        },
        signal,
        () => {},
      ),
      { message: "busy" },
    );
    assert.equal(attempts, expected);
  }
});
