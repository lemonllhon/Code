import assert from "node:assert/strict";
import { test } from "node:test";
import { localAccount, followLocal } from "./local.js";
import { stableNativeAccountIdentity } from "./identity.js";
import { verifyLocalNativeIdentity } from "./local-native-identity.js";
import type { LocalIO } from "./local-io.js";

for (const channel of ["gemini", "copilot"] as const) {
  test(`${channel} local source keeps canonical identity and verifies changed credentials`, async () => {
    let token = "original",
      alias = channel === "gemini" ? "old@example.test" : "old";
    let subject = "123",
      calls = 0;
    const io: LocalIO = {
      home: "/fixture",
      platform: "linux",
      environment: {},
      read: async (path) => {
        if (path.endsWith("oauth_creds.json"))
          return JSON.stringify({ access_token: token, refresh_token: token });
        if (path.endsWith("google_accounts.json")) return JSON.stringify({ active: alias });
        if (path.endsWith("apps.json"))
          return JSON.stringify({ "github.com:fixture": { user: alias, oauth_token: token } });
        throw new Error("absent");
      },
      write: async () => {
        throw new Error("read only");
      },
      run: async () => "",
    };
    const source = await localAccount(channel, io);
    const key = stableNativeAccountIdentity(channel, { ...source, nativeSubjectId: subject });
    const grant = { ...source, nativeSubjectId: subject, identityKey: key, accountId: subject };
    const verify = verifyLocalNativeIdentity(async (input, init) => {
      calls++;
      assert.ok(
        String(input).startsWith(
          channel === "gemini" ? "https://www.googleapis.com/" : "https://api.github.com/",
        ),
      );
      assert.ok(new Headers(init?.headers).get("authorization")?.includes(token));
      return Response.json({ id: subject, email: alias, login: alias });
    });
    assert.equal((await followLocal(grant, io, undefined, verify)).identityKey, key);
    assert.equal(calls, 0, "unchanged source needs no identity request");
    if (channel === "gemini")
      assert.equal(
        (await followLocal({ ...grant, access: "host-renewed" }, io, undefined, verify)).access,
        "host-renewed",
      );
    token = "rotated";
    alias = channel === "gemini" ? "renamed@example.test" : "renamed";
    const next = await followLocal(grant, io, undefined, verify);
    assert.equal(next.access, token);
    assert.equal(next.nativeSubjectId, "123");
    assert.equal(next.identityKey, key);
    assert.equal(calls, 1);
    assert.equal((await followLocal(next, io, undefined, verify)).identityKey, key);
    assert.equal(calls, 1, "accepted source snapshot is reusable");
    token = "reassigned";
    subject = "456";
    await assert.rejects(followLocal(next, io, undefined, verify), /changed|signed out/);
    assert.equal(next.access, "rotated", "failed verification cannot mutate committed grant");
    subject = "123";
    const controller = new AbortController();
    await assert.rejects(
      followLocal(
        next,
        io,
        controller.signal,
        verifyLocalNativeIdentity(async () => {
          controller.abort(new Error("cancelled local proof"));
          return Response.json({ id: subject });
        }),
      ),
      /cancelled local proof/,
    );
  });
}

test("Copilot local source cannot send another realm's credentials during follow", async () => {
  let host = "team.ghe.com",
    calls = 0;
  const io: LocalIO = {
    home: "/fixture",
    platform: "linux",
    environment: {},
    read: async (path) => {
      if (path.endsWith("apps.json"))
        return JSON.stringify({ [host + ":fixture"]: { user: "fixture", oauth_token: "token" } });
      throw new Error("absent");
    },
    write: async () => {},
    run: async () => "",
  };
  const source = await localAccount("copilot", io);
  const grant = {
    ...source,
    nativeSubjectId: "123",
    identityKey: stableNativeAccountIdentity("copilot", { ...source, nativeSubjectId: "123" }),
  };
  host = "another.ghe.com";
  await assert.rejects(
    followLocal(
      grant,
      io,
      undefined,
      verifyLocalNativeIdentity(async () => {
        calls++;
        return Response.json({ id: "123" });
      }),
    ),
    /changed|signed out/,
  );
  assert.equal(calls, 0);
});
