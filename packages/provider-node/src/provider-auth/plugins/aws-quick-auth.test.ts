import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { quickFixture, tenant, fixtureSession } from "./aws-quick-test-support.js";
import { quickGrant, quickIdentity, sessionFromQuickGrant } from "./aws-quick-session.mjs";

const oidc = "https://oidc.us-east-1.amazonaws.com";
const discovery = { issuerUrl: oidc, tenantUrl: tenant, idcRegion: "us-east-1" };
const http = async (
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
) => {
  let reply;
  if (request.url!.includes("openid-configuration")) reply = { token_endpoint: oidc + "/token" };
  if (request.url === "/client/register")
    reply = { clientId: "fixture-client", clientSecret: "fixture-secret" };
  if (request.url === "/token")
    reply = {
      accessToken: "fixture-access",
      refreshToken: "fixture-rotated",
      idToken: "fixture-id",
      expiresIn: 3600,
    };
  if (request.url!.endsWith("/user-info"))
    reply = { email: "fixture@example.test", awsAccountId: "fixture-account" };
  if (!reply) return false;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(reply));
  return true;
};

test(
  "Quick real browser OAuth validates nonce/state and PKCE then returns Host-owned rotating credentials",
  { timeout: 15000 },
  async (t) => {
    const f = await quickFixture(t, { http });
    const challenge = await f.driver.authorize("0", {}, AbortSignal.timeout(10000));
    const surface = new URL(challenge.url!).searchParams.get("qwSurface")!.split(":");
    const base = `http://127.0.0.1:${surface[2]}`;
    const callback = new URL(base + "/callback");
    for (const [key, value] of Object.entries({ ...discovery, nonce: "wrong" }))
      callback.searchParams.set(key, value);
    assert.equal((await fetch(callback, { redirect: "manual" })).status, 400);
    assert.equal(f.requests.length, 0);
    callback.searchParams.set("nonce", surface[1]!);
    const registration = await fetch(callback, { redirect: "manual" });
    assert.equal(registration.status, 302);
    const auth = new URL(registration.headers.get("location")!);
    const returnTo = new URL(auth.searchParams.get("redirect_uri")!);
    returnTo.searchParams.set("code", "fixture-code");
    returnTo.searchParams.set("state", "wrong");
    assert.equal((await fetch(returnTo)).status, 400);
    const completed = challenge.complete();
    returnTo.searchParams.set("state", auth.searchParams.get("state")!);
    assert.equal((await fetch(returnTo)).status, 200);
    const grant = await completed;
    assert.equal(grant.type, "oauth");
    assert.equal(grant.refresh, "fixture-rotated");
    const token = JSON.parse(f.requests.find((r) => r.url === "/token")!.body);
    assert.equal(
      createHash("sha256").update(token.codeVerifier).digest("base64url"),
      auth.searchParams.get("code_challenge"),
    );
    assert.equal(token.redirectUri, auth.searchParams.get("redirect_uri"));
    assert.equal(grant.accountId, quickIdentity(sessionFromQuickGrant(grant)));
  },
);

test("Quick copy-link accepts explicit discovery without any disk session store", async (t) => {
  const f = await quickFixture(t, { http });
  const challenge = await f.driver.authorize(
    "1",
    { discoveryUrl: "http://127.0.0.1:1/callback?" + new URLSearchParams(discovery) },
    AbortSignal.timeout(10000),
  );
  assert.equal(challenge.method, "code");
  const auth = new URL(challenge.url!),
    back = new URL(auth.searchParams.get("redirect_uri")!);
  back.searchParams.set("code", "fixture-code");
  back.searchParams.set("state", auth.searchParams.get("state")!);
  const grant = await challenge.complete(back.href);
  assert.equal(grant.access, "fixture-id");
  assert.equal(grant.refresh, "fixture-rotated");
});

test("Quick OAuth cancellation closes callback listener and rejects late completion", async (t) => {
  const f = await quickFixture(t, { http });
  const challenge = await f.driver.authorize("0", {}, AbortSignal.timeout(10000));
  const port = new URL(challenge.url!).searchParams.get("qwSurface")!.split(":")[2];
  challenge.cancel?.();
  await f.driver.dispose?.();
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  await assert.rejects(challenge.complete());
});

test("Quick refresh rotation commits through Host and a changed tenant/user fails closed", async (t) => {
  const f = await quickFixture(t, { http });
  f.readGrant().expires = Date.now() - 1000;
  await f.driver.quota!(f.context);
  assert.equal(f.readGrant().refresh, "fixture-rotated");
  assert.equal(f.requests.filter((r) => r.url === "/token").length, 1);
  const session = fixtureSession();
  const different = {
    ...session,
    tenant_url: tenant.replace("cell001", "cell002"),
    ws_host: new URL(tenant.replace("cell001", "cell002")).host,
  };
  assert.notEqual(quickIdentity(session), quickIdentity(different));
  assert.equal(
    quickIdentity(session),
    quickIdentity({
      ...session,
      email: "FIXTURE@EXAMPLE.TEST",
      user_info: { ...session.user_info, email: " FIXTURE@EXAMPLE.TEST " },
    }),
  );
  assert.throws(() => quickGrant(different, "oauth", quickIdentity(session)), /account changed/);
  const desktop = quickGrant({ ...session, _raw: { refresh_token: "desktop-secret" } }, "desktop");
  assert.equal(desktop.refresh, "");
  assert.equal(JSON.stringify(desktop).includes("desktop-secret"), false);
});
