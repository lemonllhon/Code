// 行为契约见 specs/oauth-proxy-hot-update.md：工具链保持原进程，新链读取最新代理。
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Dispatcher } from "undici";
import { createAuthDriver } from "../index.js";
import { createHostApiNetworkTransport } from "../../provider-network.js";
import type { AuthDriverContext } from "../driver.js";
import { claudeGrant } from "./claude-process.js";
import { ClaudeRoutingRelay } from "./claude-routing-relay.js";
import { record, list } from "./common.js";

test(
  "Claude native factory retains the active tool process and gives a new chain the latest proxy environment",
  { timeout: 15_000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "lcode-native-claude-network-"));
    const executable = join(folder, "fake-claude.mjs"),
      log = join(folder, "process-env.jsonl");
    await writeFile(log, "");
    await writeFile(
      executable,
      `
import readline from "node:readline";
import { appendFile } from "node:fs/promises";
const args=process.argv.slice(2), config=JSON.parse(args[args.indexOf("--mcp-config")+1]).mcpServers.lcode;
await appendFile(process.env.LCODE_FAKE_NETWORK_LOG,JSON.stringify({proxy:process.env.HTTPS_PROXY,noProxy:process.env.NO_PROXY})+"\\n");
const emit=event=>process.stdout.write(JSON.stringify({type:"stream_event",event})+"\\n");
const start=()=>emit({type:"message_start",message:{id:"fixture",role:"assistant",content:[],model:"sonnet",usage:{input_tokens:1,output_tokens:0}}});
const stop=reason=>{emit({type:"message_delta",delta:{stop_reason:reason},usage:{output_tokens:1}});emit({type:"message_stop"});};
const input=readline.createInterface({input:process.stdin});
input.once("line",async()=>{
  start();
  emit({type:"content_block_start",index:0,content_block:{type:"tool_use",id:"fixture-tool",name:"mcp__lcode__read_file",input:{path:"a"}}});
  emit({type:"content_block_stop",index:0});stop("tool_use");
  const response=await fetch(config.url,{method:"POST",headers:{...config.headers,"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"read_file",arguments:{path:"a"}}})});
  const result=await response.json();start();
  emit({type:"content_block_start",index:0,content_block:{type:"text",text:result.result.content[0].text}});
  emit({type:"content_block_stop",index:0});stop("end_turn");
  process.stdout.write(JSON.stringify({type:"result",is_error:false})+"\\n");input.close();
});
`,
    );
    const previous = { bin: process.env.LCODE_CLAUDE_BIN, log: process.env.LCODE_FAKE_NETWORK_LOG };
    process.env.LCODE_CLAUDE_BIN = executable;
    process.env.LCODE_FAKE_NETWORK_LOG = log;
    let proxy = "http://127.0.0.1:11111",
      noProxy = "fixture-a";
    const driver = await createAuthDriver("claude", {
      resolveNetwork: async () => ({ httpProxy: proxy, noProxy }),
    });
    t.after(async () => {
      await driver.dispose?.();
      if (previous.bin === undefined) delete process.env.LCODE_CLAUDE_BIN;
      else process.env.LCODE_CLAUDE_BIN = previous.bin;
      if (previous.log === undefined) delete process.env.LCODE_FAKE_NETWORK_LOG;
      else process.env.LCODE_FAKE_NETWORK_LOG = previous.log;
      await rm(folder, { recursive: true, force: true });
    });
    let grant = claudeGrant({
      claudeAiOauth: {
        accessToken: "fixture-access",
        refreshToken: "fixture-refresh",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    const context: AuthDriverContext = {
      connectionId: "fixture-native-network",
      read: async () => grant,
      write: async (next) => {
        grant = next;
      },
    };
    const common = {
      model: "sonnet",
      stream: true,
      tools: [
        {
          name: "read_file",
          input_schema: { type: "object", properties: { path: { type: "string" } } },
        },
      ],
    };
    const original = { role: "user", content: "read a" };
    const request = (messages: unknown[], stream = true) =>
      new Request("https://api.anthropic.com/v1/messages", {
        method: "POST",
        body: JSON.stringify({ ...common, stream, messages }),
      });
    const first = await (await driver.fetch(request([original]), context)).text();
    const toolId = /"id":"(toolu_lcode_[^"]+)"/.exec(first)?.[1];
    assert.ok(toolId);
    proxy = "http://127.0.0.1:22222";
    noProxy = "fixture-b";
    const continued = await driver.fetch(
      request(
        [
          original,
          {
            role: "assistant",
            content: [{ type: "tool_use", id: toolId, name: "read_file", input: { path: "a" } }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolId, content: "continued" }],
          },
        ],
        false,
      ),
      context,
    );
    assert.equal(record(list(record(await continued.json()).content)[0]).text, "continued");
    const read = async () =>
      (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    assert.deepEqual(
      await read(),
      [{ proxy: "http://127.0.0.1:11111", noProxy: "fixture-a" }],
      "tool continuation must retain its original process",
    );
    assert.match(
      await (await driver.fetch(request([{ role: "user", content: "new chain" }]), context)).text(),
      /tool_use/,
    );
    assert.deepEqual(await read(), [
      { proxy: "http://127.0.0.1:11111", noProxy: "fixture-a" },
      { proxy: "http://127.0.0.1:22222", noProxy: "fixture-b" },
    ]);
  },
);

test(
  "Claude single-attempt relay resolves a new Host route on its next admitted request",
  { timeout: 10_000 },
  async (t) => {
    let httpProxy = "http://127.0.0.1:11111";
    const routes: string[] = [];
    const transport = createHostApiNetworkTransport(async () => ({ httpProxy }), {
      createDispatcher: async (route) => {
        assert.equal(route.kind, "proxy");
        if (route.kind === "proxy") routes.push(route.proxyUrl);
        return { close: async () => {}, destroy: async () => {} } as unknown as Dispatcher;
      },
      fetch: async () => Response.json({ fixture: true }),
    });
    const relay = new ClaudeRoutingRelay(transport.fetch);
    const signal = new AbortController().signal;
    const endpoint = await relay.start(signal);
    t.after(async () => {
      await relay.dispose();
      await transport.disposeAndWait();
    });
    const send = () => fetch(endpoint + "/v1/messages", { method: "POST", body: "{}" });
    assert.equal(record(await (await send()).json()).fixture, true);
    httpProxy = "http://127.0.0.1:22222";
    await relay.begin(signal);
    assert.equal(record(await (await send()).json()).fixture, true);
    assert.deepEqual(routes, ["http://127.0.0.1:11111/", "http://127.0.0.1:22222/"]);
  },
);
