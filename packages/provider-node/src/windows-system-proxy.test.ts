import assert from "node:assert/strict";
import test from "node:test";
import {
  invalidateWindowsSystemProxyCache,
  parseWindowsInternetSettingsRegOutput,
  readWindowsSystemProxy,
  resolveWindowsSystemProxyForUrl,
} from "./windows-system-proxy.js";

test("X06 windows-system-proxy parses per-scheme ProxyServer, ProxyOverride <local>, and wildcard bypasses", () => {
  const regOut = [
    "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
    "    ProxyEnable    REG_DWORD    0x1",
    "    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7891",
    "    ProxyOverride    REG_SZ    *.corp.local;10.*;<local>",
  ].join("\r\n");

  const parsed = parseWindowsInternetSettingsRegOutput(regOut);
  assert.equal(parsed.enabled, true);
  assert.deepEqual(resolveWindowsSystemProxyForUrl("https://api.example.com/v1", parsed), {
    kind: "proxy",
    proxyUrl: "http://127.0.0.1:7891",
  });
  assert.deepEqual(resolveWindowsSystemProxyForUrl("http://api.example.com/v1", parsed), {
    kind: "proxy",
    proxyUrl: "http://127.0.0.1:7890",
  });
  assert.deepEqual(resolveWindowsSystemProxyForUrl("https://git.corp.local/repo", parsed), {
    kind: "direct",
    noProxyMatched: true,
  });
  assert.deepEqual(resolveWindowsSystemProxyForUrl("http://localhost:8080/health", parsed), {
    kind: "direct",
    noProxyMatched: true,
  });
});

test("X06 readWindowsSystemProxy refreshes dynamically after short TTL without freezing startup snapshot", async () => {
  invalidateWindowsSystemProxyCache();
  let fakeNow = 10_000;
  let currentProxyPort = 7890;
  let queries = 0;

  const execQuery = async () => {
    queries += 1;
    return [
      "    ProxyEnable    REG_DWORD    0x1",
      `    ProxyServer    REG_SZ    127.0.0.1:${currentProxyPort}`,
    ].join("\r\n");
  };

  const first = await readWindowsSystemProxy({
    platform: "win32",
    ttlMs: 3_000,
    now: () => fakeNow,
    execQuery,
  });
  assert.equal(first?.defaultProxy, "http://127.0.0.1:7890");
  assert.equal(queries, 1);

  // Within TTL: served from cache
  fakeNow += 1_000;
  currentProxyPort = 9090;
  const cached = await readWindowsSystemProxy({
    platform: "win32",
    ttlMs: 3_000,
    now: () => fakeNow,
    execQuery,
  });
  assert.equal(cached?.defaultProxy, "http://127.0.0.1:7890");
  assert.equal(queries, 1);

  // After TTL expires: automatically picks up runtime Windows proxy change without restart
  fakeNow += 3_000;
  const refreshed = await readWindowsSystemProxy({
    platform: "win32",
    ttlMs: 3_000,
    now: () => fakeNow,
    execQuery,
  });
  assert.equal(refreshed?.defaultProxy, "http://127.0.0.1:9090");
  assert.equal(queries, 2);
});
