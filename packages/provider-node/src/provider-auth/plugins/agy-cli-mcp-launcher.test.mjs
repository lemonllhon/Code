import assert from "node:assert/strict";
import test from "node:test";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as launchers from "./agy-windows-mcp.mjs";

for (const platform of ["linux", "darwin"])
  test(`${platform} MCP launcher explicitly enables Node mode and quotes paths`, () => {
    const shell = launchers.agyMcpShell("/opt/LCode's app/Helper", "/tmp/中文 path/server.mjs");
    assert.match(shell, /export ELECTRON_RUN_AS_NODE=1\n/);
    assert.match(shell, /exec '\/opt\/LCode'\\''s app\/Helper' '\/tmp\/中文 path\/server.mjs'/);
    assert.ok(shell.startsWith("#!/bin/sh\n"));
  });

test(
  "POSIX MCP launcher runs the current runtime in Node mode",
  {
    skip: process.platform === "win32",
    timeout: 10000,
  },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "agy's MCP 中文-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const script = join(folder, "server's probe.mjs");
    await writeFile(
      script,
      "process.stdout.write(JSON.stringify({ mode: process.env.ELECTRON_RUN_AS_NODE }));",
    );
    const shell = join(folder, "nc");
    await writeFile(shell, launchers.agyMcpShell(process.execPath, script), { mode: 0o700 });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(shell, [], { env, timeout: 5000 });
    assert.deepEqual(JSON.parse(stdout), { mode: "1" });
  },
);

test(
  "Windows nc enables Node mode without relying on the agy environment",
  {
    skip: process.platform !== "win32",
    timeout: 15000,
  },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "agy MCP 中文-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    await launchers.buildWindowsAgyMcp(folder);
    const script = join(folder, "mcp-server.mjs");
    const source = await readFile(
      new URL("../vendor/agy-cli/mcp-server.mjs.source", import.meta.url),
      "utf8",
    );
    await writeFile(
      script,
      'if (process.env.ELECTRON_RUN_AS_NODE !== "1") process.exit(62);\n' + source,
    );
    const env = {
      ...process.env,
      LCODE_AGY_MCP_NODE: process.execPath,
      LCODE_AGY_MCP_SERVER: script,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(join(folder, "nc.exe"), ["127.0.0.1", "1"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const exit = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    t.after(() => child.kill());
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const lines = [];
    createInterface({ input: child.stdout }).on("line", (line) => lines.push(JSON.parse(line)));
    child.stdin.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }) + "\n",
    );
    assert.equal(await exit, 0, stderr);
    assert.equal(lines[0]?.result?.protocolVersion, "2025-11-25");
  },
);
