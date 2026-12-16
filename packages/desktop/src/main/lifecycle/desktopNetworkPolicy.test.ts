import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ProxyConfig, Session } from "electron";
import { EMBEDDED_BROWSER_PARTITION } from "../browser-view/browserPartition.js";
import {
  applyDesktopChromiumNetworkPolicies,
  ELECTRON_UPDATER_PARTITION,
} from "./desktopNetworkPolicy.js";

function createFakeSession() {
  let proxyConfig: ProxyConfig | null = null;
  let closedCount = 0;
  let verifyProc: Parameters<Session["setCertificateVerifyProc"]>[0] = null;
  const session = {
    async setProxy(config: ProxyConfig) {
      proxyConfig = config;
    },
    async closeAllConnections() {
      closedCount += 1;
    },
    setCertificateVerifyProc(proc: Parameters<Session["setCertificateVerifyProc"]>[0]) {
      verifyProc = proc;
    },
  } as unknown as Session;
  return {
    session,
    get proxyConfig() {
      return proxyConfig;
    },
    get closedCount() {
      return closedCount;
    },
    get verifyProc() {
      return verifyProc;
    },
  };
}

test("applyDesktopChromiumNetworkPolicies 统一覆盖 default、embedded-browser 与 electron-updater({ cache: false }) 分区", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-network-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const defaultTarget = createFakeSession();
  const browserTarget = createFakeSession();
  const updaterTarget = createFakeSession();
  const partitionCalls: Array<{ partition: string; options?: { cache: boolean } }> = [];

  const provider = {
    defaultSession: defaultTarget.session,
    fromPartition(partition: string, options?: { cache: boolean }) {
      partitionCalls.push({ partition, options });
      if (partition === EMBEDDED_BROWSER_PARTITION) return browserTarget.session;
      if (partition === ELECTRON_UPDATER_PARTITION) return updaterTarget.session;
      throw new Error(`unexpected partition: ${partition}`);
    },
  };

  const infos: string[] = [];
  const warns: string[] = [];
  const logger = {
    info: (...args: unknown[]) => infos.push(args.map(String).join(" ")),
    warn: (...args: unknown[]) => warns.push(args.map(String).join(" ")),
  };

  // 1. 未配置显式代理时：defaultSession 为 direct，embedded-browser 与 electron-updater 跟随 system，且更新器绝不放行无效证书
  await applyDesktopChromiumNetworkPolicies(
    provider,
    { embeddedBrowserAllowInsecureCertificates: true },
    logger,
  );
  assert.deepEqual(partitionCalls, [
    { partition: EMBEDDED_BROWSER_PARTITION, options: undefined },
    { partition: ELECTRON_UPDATER_PARTITION, options: { cache: false } },
  ]);
  assert.deepEqual(defaultTarget.proxyConfig, { mode: "direct" });
  assert.deepEqual(browserTarget.proxyConfig, { mode: "system" });
  assert.deepEqual(updaterTarget.proxyConfig, { mode: "system" });
  assert.equal(defaultTarget.verifyProc, null);
  assert.equal(typeof browserTarget.verifyProc, "function");
  assert.equal(
    updaterTarget.verifyProc,
    null,
    "electron-updater 禁止因内置浏览器自签开关而跳过 TLS 校验",
  );

  // 2. 显式配置 httpProxy + NO_PROXY 时：热刷后三个分区全部同步 fixed_servers
  await applyDesktopChromiumNetworkPolicies(
    provider,
    {
      httpProxy: "127.0.0.1:7890",
      httpProxyNoProxy: "localhost, 127.0.0.1, .example.invalid",
    },
    logger,
  );
  for (const target of [defaultTarget, browserTarget, updaterTarget]) {
    assert.deepEqual(target.proxyConfig, {
      mode: "fixed_servers",
      proxyRules: "http://127.0.0.1:7890",
      proxyBypassRules: "localhost,127.0.0.1,.example.invalid",
    });
    assert.equal(target.closedCount, 2);
  }
  assert.equal(warns.length, 0);
  void generateKeyPairSync;
  void writeFile;
});
