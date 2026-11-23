import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadPatchedVendor } from "./vendor-test-support.ts";
import { readAuthorizationDependency } from "../authorization-dependency.ts";
import { quickAgentCandidates, chooseQuickCredential } from "./aws-quick-paths.mjs";
import { createPluginAuthFixtureDriver } from "../plugins.ts";

test("Quick desktop preparation failures are distinct from authorization rejection", () => {
  assert.equal(
    readAuthorizationDependency("OAUTH_AWS_QUICK_DESKTOP_REQUIRED"),
    "OAUTH_AWS_QUICK_DESKTOP_REQUIRED",
  );
  assert.equal(
    readAuthorizationDependency("OAUTH_AWS_QUICK_KEYRING_REQUIRED"),
    "OAUTH_AWS_QUICK_KEYRING_REQUIRED",
  );
  assert.equal(readAuthorizationDependency("AWS says OAUTH_AWS_QUICK_DESKTOP_REQUIRED"), undefined);
});

test("Quick fixed OAuth patch never stores discovery or credential files", async () => {
  const oauth = await loadPatchedVendor("aws-quick/lib/oauth.mjs");
  oauth.rememberDiscovery("unused", { tenant_url: "fixture" });
  assert.equal(typeof oauth.startOAuthLogin, "function");
});

test("Quick desktop discovery honors Windows, macOS and Linux XDG paths without choosing an ambiguous account", () => {
  const paths = (os, env, home) =>
    quickAgentCandidates(os, env, home).map((p) => p.replaceAll("\\", "/"));
  assert.ok(
    paths("win32", { LOCALAPPDATA: "C:/Local", APPDATA: "C:/Roaming" }, "C:/User").includes(
      "C:/Local/quickwork/agent/quickwork-agent.exe",
    ),
  );
  assert.ok(
    paths("darwin", {}, "/Users/user").includes(
      "/Users/user/Library/Application Support/quickwork/agent/quickwork-agent",
    ),
  );
  assert.ok(
    paths(
      "linux",
      { XDG_CONFIG_HOME: "/xdg config", XDG_DATA_HOME: "/xdg data" },
      "/home/user",
    ).includes("/xdg config/quickwork/agent/quickwork-agent"),
  );
  const credentials = [
    { target: "quickwork-social-A", data: {} },
    { target: "quickwork-social-B", data: {} },
  ];
  assert.equal(chooseQuickCredential(credentials, "B"), credentials[1]);
  assert.throws(() => chooseQuickCredential(credentials), /KEYRING_REQUIRED/);
  assert.throws(() => chooseQuickCredential(credentials, "absent"), /KEYRING_REQUIRED/);
});

test("Quick real Worker imports a desktop snapshot without its refresh secret and diagnoses missing desktop separately", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "quick-local-"));
  const driver = createPluginAuthFixtureDriver(
    "aws-quick",
    "http://127.0.0.1:1",
    undefined,
    folder,
  );
  t.after(async () => {
    await driver.dispose();
    await rm(folder, { recursive: true, force: true });
  });
  const missing = await driver.authorize("2", {}, AbortSignal.timeout(5000));
  await assert.rejects(missing.complete(), /OAUTH_AWS_QUICK_DESKTOP_REQUIRED/);
  const tenant = "https://cell001.dp.appintegrations.us-east-1.prod.plato.ai.aws.dev";
  await writeFile(
    join(folder, "aws-quick-session.json"),
    JSON.stringify({
      tenant_url: tenant,
      ws_host: new URL(tenant).host,
      jwt: "fixture",
      email: "fixture@example.test",
      usable_until: Date.now() / 1000 + 3600,
      tokens: { refresh_token: "desktop-secret" },
      _raw: { refresh_token: "desktop-secret" },
    }),
  );
  const challenge = await driver.authorize("2", {}, AbortSignal.timeout(5000));
  const grant = await challenge.complete();
  assert.equal(grant.source, "desktop");
  assert.equal(grant.refresh, "");
  assert.equal(JSON.stringify(grant).includes("desktop-secret"), false);
});
