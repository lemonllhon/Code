import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";
import { verifyAgentBuildProvenance } from "./agent-build-provenance.mjs";

const root = resolve(import.meta.dirname, "..");
const { BOUNDED_WORKER_COMMAND } = createRequire(
  new URL("../apps/lcode-cli/packages/cli/package.json", import.meta.url),
)("@lcode/shared/bounded-worker-bootstrap");
const bundle = resolve(root, "apps/lcode-cli/packages/cli/dist/lcode.cjs");

test(
  "built bounded-worker entry avoids business startup in Node and Electron Node",
  { timeout: 20_000 },
  async (t) => {
    await verifyAgentBuildProvenance(root, await readFile(bundle));
    const cwd = await mkdtemp(join(tmpdir(), "lcode-worker-entry-"));
    t.after(async () => {
      assert.ok(relative(tmpdir(), cwd).startsWith("lcode-worker-entry-"));
      await rm(cwd, { recursive: true, force: true });
    });
    const executables = [{ name: "Node", executable: process.execPath }];
    try {
      const executable = createRequire(import.meta.url)("electron");
      await access(executable);
      executables.push({ name: "Electron Node", executable });
    } catch {
      /* 平台没有 Electron 资源时只执行 Node，不能冒充原生验收。 */
    }
    for (const { name, executable } of executables)
      await t.test(name, async () => {
        const child = fork(bundle, [BOUNDED_WORKER_COMMAND], {
          execPath: executable,
          execArgv: [],
          cwd,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
            NODE_OPTIONS: "--max-old-space-size=96 --max-semi-space-size=16",
            LCODE_STORAGE_DIR: join(cwd, "must-not-be-created"),
          },
          silent: true,
          serialization: "advanced",
        });
        const closed = new Promise((resolveClose) => child.once("close", resolveClose));
        let stderr = "";
        child.stderr.on("data", (bytes) => {
          stderr = (stderr + bytes.toString()).slice(-2000);
        });
        try {
          const result = await new Promise((resolveResult, reject) => {
            child.once("error", reject);
            child.once("close", (code) =>
              reject(new Error(`Bounded entry exited (${code}): ${stderr}`)),
            );
            child.on("message", (frame) => {
              if (frame.kind === "online")
                child.send({
                  version: 1,
                  heapMb: 96,
                  data: {},
                  maxMessageBytes: 4096,
                  source:
                    'require("node:worker_threads").parentPort.postMessage({heap:require("node:v8").getHeapStatistics().heap_size_limit,electron:process.versions.electron});',
                });
              else if (frame.kind === "error") reject(new Error(frame.message));
              else if (frame.kind === "message") resolveResult(frame.value);
            });
          });
          assert.ok(result.heap >= 96 * 1024 * 1024 && result.heap <= 160 * 1024 * 1024);
          if (name === "Electron Node") assert.ok(result.electron);
          assert.deepEqual(await readdir(cwd), []);
        } finally {
          child.kill("SIGKILL");
          await closed;
        }
      });
  },
);
