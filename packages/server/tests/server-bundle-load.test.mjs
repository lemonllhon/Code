import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const helper = join(packageRoot, "tests", "build-server-bundle.mjs");

async function freeLoopbackPort() {
  const server = createServer();
  await new Promise((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
  const { port } = server.address();
  await new Promise((resolveClosed) => server.close(resolveClosed));
  return port;
}

function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  if (process.platform === "win32") {
    execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => {});
  } else {
    child.kill("SIGKILL");
  }
  return exited;
}

test(
  "server ESM bundle starts with the managed development environment",
  { timeout: 120_000 },
  async (t) => {
    // 产物放在 node_modules 下：既在仓库内保证外部依赖可解析，又不进入 git 工作区。
    const outDir = join(
      packageRoot,
      "node_modules",
      ".cache",
      `lcode-server-bundle-${process.pid}-${Date.now()}`,
    );
    const dataDir = await mkdtemp(join(tmpdir(), "lcode-server-bundle-data-"));
    t.after(async () => {
      await rm(outDir, { recursive: true, force: true });
      await rm(dataDir, { recursive: true, force: true });
    });

    await execFileAsync(process.execPath, ["--import", "tsx", helper, outDir, packageRoot], {
      cwd: packageRoot,
      timeout: 90_000,
    });

    const port = await freeLoopbackPort();
    const child = spawn(process.execPath, [join(outDir, "entry-http.js")], {
      cwd: packageRoot,
      env: {
        ...process.env,
        LCODE_SERVER_PORT: String(port),
        LCODE_SERVER_HOST: "127.0.0.1",
        LCODE_RUNTIME_ENVIRONMENT_ID: "bundle-load-test",
        LCODE_DATA_BASE_DIR: dataDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    t.after(() => stopChild(child));

    let output = "";
    const ready = new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(
        () => rejectReady(new Error(`server bundle did not listen within 30s:\n${output}`)),
        30_000,
      );
      const onData = (chunk) => {
        output += chunk.toString();
        if (output.includes(`http://127.0.0.1:${port}`)) {
          clearTimeout(timer);
          resolveReady();
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`server bundle exited before listening (code ${code}):\n${output}`));
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectReady(error);
      });
    });

    await ready;
    assert.equal(child.exitCode, null);
  },
);
