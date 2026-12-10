import assert from "node:assert/strict";
import test from "node:test";
import { admitProviderAccount } from "./providerAccountAdmission.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

for (const id of ["workbuddy", "workbuddy-ai"])
  test(`${id} isolates personal, enterprise and user identities despite identical display labels`, () => {
    const rows: StoredAccount[] = [];
    const channel = { id, name: "WorkBuddy" };
    for (const [uid, enterpriseId] of [
      ["u", undefined],
      ["u", "a"],
      ["u", "b"],
      ["v", "a"],
    ])
      assert.equal(
        admitProviderAccount(rows, channel, {
          type: "oauth",
          uid,
          enterpriseId,
          accountId: "Same label",
          refresh: "shared-fixture",
        }).status,
        "added",
      );
    assert.equal(rows.length, 4);
  });

test("WorkBuddy derives legacy stable identity and preserves connection, alias, disable and check-in", () => {
  const rows: StoredAccount[] = [
    {
      connectionId: "old",
      channelId: "workbuddy",
      displayName: "My alias",
      enabled: false,
      generation: 4,
      routingEpoch: 8,
      models: [],
      checkin: { automatic: true },
      grant: {
        type: "oauth",
        uid: "u",
        enterpriseId: "a",
        accountId: "Before",
        refresh: "old-fixture",
      },
    },
  ];
  const result = admitProviderAccount(
    rows,
    { id: "workbuddy", name: "WorkBuddy" },
    {
      type: "oauth",
      uid: "u",
      enterpriseId: "a",
      enterpriseName: "Renamed company",
      accountId: "After · Renamed company",
      refresh: "rotated-fixture",
    },
  );
  assert.deepEqual(result, { status: "updated", connectionId: "old" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.displayName, "My alias");
  assert.equal(rows[0]!.enabled, false);
  assert.equal(rows[0]!.checkin?.automatic, true);
  assert.equal(rows[0]!.generation, 5);
  assert.equal(rows[0]!.routingEpoch, 9);
});

for (const matching of [true, false])
  test(`incomplete WorkBuddy legacy identity migrates only by identical credential (${matching})`, () => {
    const rows: StoredAccount[] = [];
    const channel = { id: "workbuddy", name: "WorkBuddy" };
    const old = admitProviderAccount(rows, channel, {
      type: "oauth",
      accountId: "Old",
      refresh: "fixture",
    });
    const next = admitProviderAccount(rows, channel, {
      type: "oauth",
      uid: "u",
      enterpriseId: "a",
      accountId: "New · Company",
      refresh: matching ? "fixture" : "other-fixture",
    });
    assert.equal(next.connectionId === old.connectionId, matching);
    assert.equal(rows.length, matching ? 1 : 2);
  });

test("WorkBuddy missing metadata cannot erase a confirmed identity or merge by name", () => {
  const rows: StoredAccount[] = [];
  const channel = { id: "workbuddy", name: "WorkBuddy" };
  admitProviderAccount(rows, channel, {
    type: "oauth",
    uid: "u",
    enterpriseId: "a",
    accountId: "Label",
    refresh: "fixture",
  });
  const key = rows[0]!.grant.identityKey;
  assert.equal(
    admitProviderAccount(rows, channel, { type: "oauth", accountId: "Label", refresh: "other" })
      .status,
    "added",
  );
  admitProviderAccount(rows, channel, { type: "oauth", accountId: "Label", refresh: "fixture" });
  assert.equal(rows[0]!.grant.uid, "u");
  assert.equal(rows[0]!.grant.enterpriseId, "a");
  assert.equal(rows[0]!.grant.identityKey, key);
});
