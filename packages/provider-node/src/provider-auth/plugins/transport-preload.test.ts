import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

test("bundled auth Worker does not execute the Host's preload or TypeScript loader", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "auth-preload-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const preload = join(directory, "host-only.cjs");
  await writeFile(
    preload,
    `const {isMainThread, workerData} = require("node:worker_threads"); if (!isMainThread && workerData?.channel === "qoder") throw new Error("Host preload leaked into the provider Worker");`,
  );
  const parent = join(directory, "parent.mjs");
  await writeFile(
    parent,
    `import {PluginWorkerTransport} from ${JSON.stringify(new URL("./transport.ts", import.meta.url).href)};
    const worker = new PluginWorkerTransport("qoder");
    try { const methods = await worker.call("methods"); if (!methods.length) throw new Error("Missing methods"); process.stdout.write("isolated-ready"); }
    finally { await worker.dispose(); }`,
  );
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "--require", preload, parent],
    { windowsHide: true, timeout: 6000 },
  );
  assert.equal(stdout, "isolated-ready");
});
