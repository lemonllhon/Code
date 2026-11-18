import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { rootCertificates } from "node:tls";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAuthDriver } from "../index.js";
import { claudeGrant } from "./claude-process.js";
import { record, list } from "./common.js";
import type { HostApiNetworkOptions } from "../../provider-network.js";

test(
  "Claude new processes clear revoked CA and mixed-case Host proxy variables without mutating the Host",
  { timeout: 15_000 },
  async (t) => {
    const controlled = /^(?:https?_proxy|all_proxy|no_proxy|node_extra_ca_certs)$/i;
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => controlled.test(key)),
    );
    const previousBin = process.env.LCODE_CLAUDE_BIN;
    const folder = await mkdtemp(join(tmpdir(), "lcode-claude-network-revocation-"));
    const executable = join(folder, "fake-claude.mjs"),
      selectedCa = join(folder, "selected-ca.pem");
    await writeFile(selectedCa, rootCertificates[0]!);
    await writeFile(
      executable,
      `
import readline from "node:readline";
const emit=event=>process.stdout.write(JSON.stringify({type:"stream_event",event})+"\\n");
const input=readline.createInterface({input:process.stdin});
input.once("line",()=>{
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:https?_proxy|all_proxy|no_proxy|node_extra_ca_certs)$/i.test(key)));
 emit({type:"message_start",message:{id:"fixture",role:"assistant",content:[],model:"sonnet",usage:{input_tokens:1,output_tokens:0}}});
 emit({type:"content_block_start",index:0,content_block:{type:"text",text:JSON.stringify(env)}});
 emit({type:"content_block_stop",index:0});
 emit({type:"message_delta",delta:{stop_reason:"end_turn"},usage:{output_tokens:1}});emit({type:"message_stop"});
 process.stdout.write(JSON.stringify({type:"result",is_error:false})+"\\n");input.close();
});
`,
    );
    for (const key of Object.keys(inherited)) delete process.env[key];
    process.env.Https_Proxy = "http://stale-host.test:8080";
    process.env.All_Proxy = "socks5://stale-host.test:1080";
    process.env.No_Proxy = "stale-host.test";
    process.env.NODE_EXTRA_CA_CERTS = join(folder, "stale-host-ca.pem");
    process.env.node_extra_ca_certs = join(folder, "stale-lower-ca.pem");
    process.env.LCODE_CLAUDE_BIN = executable;
    const host = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => controlled.test(key)),
    );
    let network: HostApiNetworkOptions = {
      httpProxy: "http://selected.test:8080",
      noProxy: "selected.test",
      caCertPath: selectedCa,
    };
    const driver = await createAuthDriver("claude", { resolveNetwork: async () => network });
    t.after(async () => {
      await driver.dispose?.();
      for (const key of Object.keys(process.env)) if (controlled.test(key)) delete process.env[key];
      Object.assign(process.env, inherited);
      if (previousBin === undefined) delete process.env.LCODE_CLAUDE_BIN;
      else process.env.LCODE_CLAUDE_BIN = previousBin;
      await rm(folder, { recursive: true, force: true });
    });
    let grant = claudeGrant({
      claudeAiOauth: {
        accessToken: "fixture",
        refreshToken: "fixture",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    const read = async () => {
      const response = await driver.fetch(
        new Request("https://api.anthropic.com/v1/messages", {
          method: "POST",
          body: JSON.stringify({
            model: "sonnet",
            stream: false,
            messages: [{ role: "user", content: "fixture" }],
          }),
        }),
        {
          connectionId: "fixture-revocation",
          read: async () => grant,
          write: async (next) => {
            grant = next;
          },
        },
      );
      return JSON.parse(
        String(record(list(record(await response.json()).content)[0]).text),
      ) as Record<string, string>;
    };
    const first = await read();
    for (const [key, value] of Object.entries(first)) {
      if (/^https?_proxy$/i.test(key)) assert.equal(value, "http://selected.test:8080");
      if (/^all_proxy$/i.test(key)) assert.equal(value, "");
      if (/^no_proxy$/i.test(key)) assert.equal(value, "selected.test");
      if (/^node_extra_ca_certs$/i.test(key)) assert.equal(value, selectedCa);
    }
    assert.equal(first.NODE_EXTRA_CA_CERTS, selectedCa);
    network = { forceDirect: true };
    const revoked = await read();
    assert.equal(
      Object.keys(revoked).some((key) => /^node_extra_ca_certs$/i.test(key)),
      false,
      "removed CA must not reappear from the Host environment",
    );
    for (const [key, value] of Object.entries(revoked))
      if (controlled.test(key)) assert.equal(value, "", key);
    assert.deepEqual(
      Object.fromEntries(Object.entries(process.env).filter(([key]) => controlled.test(key))),
      host,
    );
  },
);
