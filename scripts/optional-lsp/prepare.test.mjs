import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("prepare.mjs", import.meta.url));

test("reject bad checksums before extraction and never replace installed files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "optional-lsp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const target = join(dir, "servers");
  const existing = join(target, "java", "jdtls");
  const run = () => promisify(execFile)(process.execPath, [script, "java", dir, target]);
  await writeFile(join(dir, "jdt-language-server-1.58.0-202604151538.tar.gz"), "not a tarball");
  await assert.rejects(run(), /SHA-256/);
  await mkdir(existing, { recursive: true });
  await writeFile(join(existing, "local"), "existing");
  await assert.rejects(run(), /already exists/);
  assert.deepEqual(await readdir(existing), ["local"]);
});
