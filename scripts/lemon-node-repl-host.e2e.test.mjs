import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { chromium } from "playwright-core";
import { createManagedCdpBrowserRuntime } from "../apps/lcode-cli/packages/adapters/src/browser/index.ts";
import { createNodeReplBrowserBroker } from "../apps/lcode-cli/packages/bootstrap/src/app/node-repl-browser-broker.ts";
import { buildNodeReplHostBundle } from "../apps/lcode-cli/packages/node-repl-host/scripts/build.mjs";
import { buildBrowserUsePluginBundles } from "../apps/lcode-cli/packages/browser-use-plugin/scripts/build.mjs";

const hostRequire = createRequire(
  new URL("../apps/lcode-cli/packages/node-repl-host/package.json", import.meta.url),
);
const { Client } = await import(
  pathToFileURL(hostRequire.resolve("@modelcontextprotocol/client")).href
);
const { StdioClientTransport } = await import(
  pathToFileURL(hostRequire.resolve("@modelcontextprotocol/client/stdio")).href
);

test(
  "Lemon 共用宿主通过真实 MCP/Worker/broker 操作本地网页并保持 fresh kernel",
  { timeout: 60_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lemon-host-e2e-"));
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    const pluginRoot = join(root, "browser-use");
    await mkdir(pluginRoot);
    await cp(
      resolve(import.meta.dirname, "../apps/lcode-cli/packages/browser-use-plugin/docs"),
      join(pluginRoot, "docs"),
      { recursive: true },
    );
    await buildBrowserUsePluginBundles({
      browserClientOutfile: join(pluginRoot, "scripts/browser-client.mjs"),
    });
    const outfile = join(root, "host/server.js");
    await buildNodeReplHostBundle({ outfile });
    const server = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        '<!doctype html><title>Lemon Host</title><label>名字<input aria-label="名字"></label><button onclick="document.getElementById(\'result\').textContent=document.querySelector(\'input\').value">确认</button><p id="result"></p>',
      );
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const runtime = createManagedCdpBrowserRuntime({ executablePath: chromium.executablePath() });
    const broker = createNodeReplBrowserBroker({
      browserControlPort: runtime.browserControlPort,
      logger: { debug() {}, warn() {}, error() {} },
    });
    await broker.ready;
    const env = {
      ...process.env,
      LCODE_PLUGIN_ROOT: pluginRoot,
      LCODE_NODE_REPL_BROWSER_BROKER_SOCKET: broker.socketPath,
      LCODE_NODE_REPL_BROWSER_BROKER_TOKEN: broker.token,
    };
    for (const key of Object.keys(env)) if (key.startsWith("LCODE_CUA_")) delete env[key];
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [outfile],
      cwd: root,
      env,
      stderr: "pipe",
    });
    transport.stderr?.resume();
    const client = new Client(
      { name: "lemon-host-fixture", version: "1" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    t.after(async () => {
      await client.close();
      await broker.close();
      await runtime.close();
      await new Promise((done) => server.close(done));
      await rm(root, { recursive: true, force: true });
    });
    await client.connect(transport);
    assert.equal(client.getServerVersion().version, "0.1.0");
    assert.deepEqual(
      (await client.listTools()).tools.map(({ name }) => name),
      ["js"],
    );
    const call = (code) =>
      client.callTool({
        name: "js",
        arguments: { code, title: "验证 Lemon 浏览器宿主", timeout_ms: 15_000 },
        _meta: {
          "com.zcode/request-context": {
            runtime_scope: "main",
            session_id: "lemon-host-e2e",
            turn_id: "turn-1",
          },
        },
      });
    const bootstrap = `const {join}=await import('node:path');const {pathToFileURL}=await import('node:url');const {setupBrowserRuntime}=await import(pathToFileURL(join(process.env.LCODE_PLUGIN_ROOT,'scripts/browser-client.mjs')).href);await setupBrowserRuntime({globals:globalThis});`;
    const result = await call(
      `${bootstrap} const browser=await agent.browsers.get('cdp'); const tab=await browser.tabs.new(); await tab.goto('http://127.0.0.1:${server.address().port}');await tab.playwright.getByLabel('名字').fill('Lemon verified');await tab.playwright.getByRole('button',{name:'确认',exact:true}).click();nodeRepl.write(await tab.playwright.domSnapshot());var previousBinding=true;`,
    );
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.match(JSON.stringify(result), /Lemon verified/);
    assert.match(JSON.stringify(await call("nodeRepl.write(typeof previousBinding)")), /undefined/);
  },
);
