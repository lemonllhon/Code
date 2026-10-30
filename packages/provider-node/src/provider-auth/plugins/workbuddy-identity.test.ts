import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "./backport-test-support.js";
import { loadPatchedVendor } from "./vendor-test-support.js";

for (const channel of ["workbuddy", "workbuddy-ai"])
  for (const enterprise of ["known", "ambiguous"])
    test(`${channel} browser grant requires a provable enterprise identity (${enterprise})`, async (t) => {
      const f = await fixture(t, channel, ({ path }) => {
        const data = path.includes("/auth/state")
          ? { state: "fixture", authUrl: "https://fixture.invalid/login" }
          : path.includes("/auth/token")
            ? { accessToken: "fixture", refreshToken: "fixture" }
            : path.includes("/login/account")
              ? {
                  uid: "fixture-user",
                  nickname: "Same label",
                  type: "enterprise",
                  ...(enterprise === "known"
                    ? { enterpriseId: "fixture-enterprise", enterpriseName: "Fixture company" }
                    : {}),
                }
              : { accounts: [] };
        return { json: { code: 0, data } };
      });
      const challenge = await f.driver.authorize("0", {}, new AbortController().signal);
      if (enterprise === "ambiguous")
        await assert.rejects(challenge.complete(), /enterprise|identity/iu);
      else {
        const grant = await challenge.complete();
        assert.equal(grant.uid, "fixture-user");
        assert.equal(grant.enterpriseId, "fixture-enterprise");
        assert.match(grant.accountId!, /Fixture company/u);
      }
    });

test("WorkBuddy desktop identity cannot silently follow an external app's changed user or organization", async () => {
  const { sameDesktopIdentity, hasDesktopIdentity } = await loadPatchedVendor(
    "workbuddy/index.mjs",
    ["sameDesktopIdentity", "hasDesktopIdentity"],
  );
  const original = { uid: "u", enterpriseId: "a" };
  assert.equal(sameDesktopIdentity(original, { ...original }), true);
  assert.equal(sameDesktopIdentity(original, { uid: "u", enterpriseId: "b" }), false);
  assert.equal(sameDesktopIdentity(original, { uid: "u" }), false);
  assert.equal(sameDesktopIdentity(original, { uid: "v", enterpriseId: "a" }), false);
  assert.equal(sameDesktopIdentity({}, {}), false);
  assert.equal(hasDesktopIdentity({ uid: "u", type: "enterprise" }), false);
  assert.equal(hasDesktopIdentity({ uid: "u", type: "personal" }), true);
  assert.equal(hasDesktopIdentity({ uid: "u", type: "enterprise", enterpriseId: "a" }), true);
});
