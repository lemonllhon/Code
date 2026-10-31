import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildNodeReplHostBundle } from "./build.mjs";

test(
  "built REPL preserves fresh kernels, timeout and post-OOM recovery under a large parent heap",
  { timeout: 30_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-repl-memory-"));
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    const outfile = join(root, "server.js");
    await buildNodeReplHostBundle({ outfile });
    const env = {
      ...process.env,
      NODE_OPTIONS: "--max-old-space-size=4096",
      LCODE_PLUGIN_ROOT: root,
    };
    for (const key of Object.keys(env))
      if (key.startsWith("LCODE_CUA_") || key.startsWith("LCODE_BROWSER_")) delete env[key];
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [outfile],
      cwd: root,
      env,
      stderr: "pipe",
    });
    // 使用仓库实际 MCP v2 协商，不手写已移除的 legacy initialize 流程。
    const client = new Client(
      { name: "memory-fixture", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    transport.stderr?.resume();
    t.after(async () => {
      await client.close();
      assert.ok(relative(tmpdir(), root).startsWith("lcode-repl-memory-"));
      await rm(root, { recursive: true, force: true });
    });
    await client.connect(transport);
    const js = (code, timeout_ms = 5000) =>
      client.callTool({ name: "js", arguments: { code, title: "Memory fixture", timeout_ms } });
    const first = await js('var marker="fixture";nodeRepl.write("first-success");');
    assert.match(JSON.stringify(first), /first-success/);
    const fresh = await js("nodeRepl.write(typeof marker);");
    assert.match(JSON.stringify(fresh), /undefined/);
    const combined = await js(
      'const screenshot=new Uint8Array(3*1024*1024).fill(7);nodeRepl.emitImage(screenshot);({state:"fixture",screenshot});',
    );
    assert.equal(combined.isError, undefined);
    assert.equal(
      Buffer.from(combined.content.find((block) => block.type === "image").data, "base64")
        .byteLength,
      3 * 1024 * 1024,
    );
    assert.ok(
      combined.content
        .filter((block) => block.type === "text")
        .every((block) => block.text.length < 3000),
    );
    const expectFailure = async (code, timeoutMs) => {
      try {
        const result = await js(code, timeoutMs);
        assert.equal(result.isError, true);
      } catch (error) {
        assert.match(error.message, /timeout|timed out|abort|memory|heap|exited/i);
      }
    };
    await expectFailure("while(true){}", 500);
    await expectFailure(
      'const retained=[];while(true)retained.push(new Array(100000).fill("retained"));',
      5000,
    );
    assert.ok((await client.listTools()).tools.some((tool) => tool.name === "js"));
    const following = await js('nodeRepl.write("after-oom-success");');
    assert.match(JSON.stringify(following), /after-oom-success/);
  },
);
