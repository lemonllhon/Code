import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createLocalModels } from "./local.js";
import { createProbeAudio, matchesProbe } from "./sample.js";

const id = "x-asr-480ms-punct-int8";
const opts = () => ({
  signal: new AbortController().signal,
  onInterim: () => {},
  onFailure: () => {},
});
async function temp(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-x-test-"));
  const models = createLocalModels(root, () => {});
  t.after(async () => {
    models.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { root, models };
}

test("offline: listing doesn't install anything; caller cannot select a directory", async (t) => {
  const { root, models } = await temp(t);
  assert.equal((await models.list())[0]?.status, "notDownloaded");
  await assert.rejects(models.download("../bad"));
  await assert.rejects(models.remove("../bad"));
  await assert.rejects(models.open(id, opts()));
  assert.deepEqual(await readdir(root), []);
});

test("offline: damaged content is not marked usable; a failed repair leaves previous files in place", async (t) => {
  const { root, models } = await temp(t);
  const installed = join(root, id, "480ms-punct-int8");
  await mkdir(installed, { recursive: true });
  await writeFile(join(installed, "tokens.txt"), "bad");
  assert.equal((await models.list())[0]?.status, "corrupted");
  t.mock.method(globalThis, "fetch", async () => new Response("invalid"));
  await assert.rejects(models.download(id));
  assert.deepEqual(await readdir(installed), ["tokens.txt"]);
  await assert.rejects(models.open(id, opts()));
  await models.remove(id);
  assert.equal((await models.list())[0]?.status, "notDownloaded");
});

test("offline: concurrent callers share one transfer and cancel removes staged files", async (t) => {
  const { root, models } = await temp(t);
  const downloading = Promise.withResolvers<void>();
  const requests = t.mock.method(
    globalThis,
    "fetch",
    (_url: unknown, options: { signal: AbortSignal }) =>
      new Promise((_, reject) => {
        downloading.resolve();
        options.signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      }),
  );
  const a = models.download(id);
  const b = models.download(id);
  await downloading.promise;
  assert.equal((await models.list())[0]?.status, "downloading");
  models.cancel(id);
  await Promise.all([assert.rejects(a), assert.rejects(b)]);
  assert.equal(requests.mock.calls.length, 1);
  assert.equal((await models.list())[0]?.status, "notDownloaded");
  assert.deepEqual(await readdir(join(root, id)), []);
});

test("offline: retry immediately after cancellation starts a new transfer", async (t) => {
  const { models } = await temp(t);
  const begun = Promise.withResolvers<void>();
  let calls = 0;
  t.mock.method(globalThis, "fetch", (_url: unknown, { signal }: { signal: AbortSignal }) => {
    if (++calls > 1) return Promise.resolve(new Response("incomplete"));
    begun.resolve();
    return new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(new Error("abort")), { once: true }),
    );
  });
  const first = models.download(id);
  await begun.promise;
  models.cancel(id);
  const retry = models.download(id);
  await Promise.all([
    assert.rejects(first, /aborted/),
    assert.rejects(retry, /backend_unavailable/),
  ]);
  assert.equal(calls, 2);
});

test(
  "offline: explicit install, restart, disconnect and run real streaming model",
  { skip: process.env.LCODE_TEST_VOICE_DOWNLOAD !== "1" },
  async (t) => {
    const { root, models } = await temp(t);
    await models.download(id);
    assert.equal((await models.list())[0]?.status, "downloaded");
    models.dispose();
    t.mock.method(globalThis, "fetch", async () => {
      throw new Error("network disabled");
    });
    const isolated = createLocalModels(root, () => {});
    t.after(() => isolated.dispose());
    for (let j = 0; j < 2; j++) {
      const asr = await isolated.open(id, opts());
      const pcm = createProbeAudio();
      for (let i = 0; i < pcm.length; i += 3200) await asr.push(pcm.subarray(i, i + 3200));
      assert(matchesProbe(await asr.finish()));
      asr.close();
    }
    await isolated.remove(id);
    assert.equal((await isolated.list())[0]?.status, "notDownloaded");
  },
);
