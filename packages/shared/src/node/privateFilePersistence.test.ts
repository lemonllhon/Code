import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withFileLock } from "./privateFilePersistence.js";

test(
  "same async owner cannot wait on its own lock; independent waiters still run",
  { timeout: 3000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-reentrant-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const key = join(root, "document");
    const release = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const owner = withFileLock(key, async () => {
      entered.resolve();
      await assert.rejects(
        withFileLock(key, async () => {}),
        /reentrant/i,
      );
      await release.promise;
    });
    await entered.promise;
    const next = withFileLock(key, async () => "done");
    release.resolve();
    await owner;
    assert.equal(await next, "done");
  },
);
