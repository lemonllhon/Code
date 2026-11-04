import assert from "node:assert/strict";
import test from "node:test";
import { exportPortableProviderGrant, stableNativeAccountIdentity } from "@lcode/provider-node";
import { admitProviderAccount } from "./providerAccountAdmission.js";
import { createProviderAccountContext } from "./providerAccountContext.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

test("opaque Google subjects preserve case and portable identity while GitHub IDs require digits", () => {
  const grant = {
    type: "oauth" as const,
    nativeSubjectId: "Subject-A",
    accountId: "Subject-A",
    email: "fixture@example.test",
  };
  assert.notEqual(
    stableNativeAccountIdentity("gemini", grant),
    stableNativeAccountIdentity("gemini", { ...grant, nativeSubjectId: "subject-a" }),
  );
  assert.equal(stableNativeAccountIdentity("copilot", grant), undefined);
  assert.equal(exportPortableProviderGrant("gemini", grant).grant.nativeSubjectId, "Subject-A");
  assert.equal(
    stableNativeAccountIdentity("gemini", { accountId: "fixture@example.test" }),
    undefined,
  );
});

test("a unique legacy credential may upgrade, ambiguity and recycled aliases cannot merge", () => {
  const accounts: StoredAccount[] = [],
    channel = { id: "gemini", name: "Gemini" };
  const legacy = {
    type: "oauth" as const,
    accountId: "fixture@example.test",
    identityKey: "old-email-key",
    refresh: "fixture-refresh",
  };
  const first = admitProviderAccount(accounts, channel, legacy);
  const proven = {
    ...legacy,
    accountId: "opaque-subject",
    nativeSubjectId: "opaque-subject",
    identityKey: "subject-key",
  };
  assert.equal(admitProviderAccount(accounts, channel, proven).connectionId, first.connectionId);
  const next = admitProviderAccount(accounts, channel, legacy);
  assert.equal(next.connectionId, first.connectionId);
  assert.equal(accounts[0]!.grant.nativeSubjectId, "opaque-subject");
  assert.equal(
    admitProviderAccount(accounts, channel, { ...legacy, refresh: "another-refresh" }).status,
    "added",
  );
  const ambiguous = [
    structuredClone(accounts[0]!),
    { ...structuredClone(accounts[0]!), connectionId: "duplicate" },
  ];
  assert.equal(admitProviderAccount(ambiguous, channel, proven).status, "added");
});

test("legacy subject reauthorization invalidates old refresh commits and deletion prevents resurrection", async () => {
  let accounts: StoredAccount[] = [],
    channel = { id: "copilot", name: "Copilot" };
  const first = admitProviderAccount(accounts, channel, {
    type: "oauth",
    accountId: "123",
    identityKey: "legacy-login",
    access: "fixture-old",
  });
  const account = accounts[0]!;
  const context = createProviderAccountContext(
    {
      read: async () => accounts,
      mutate: async (update) => {
        update(accounts);
      },
    },
    account,
  );
  const commit = context.captureRefreshCommit!();
  admitProviderAccount(accounts, channel, {
    type: "oauth",
    accountId: "123",
    nativeSubjectId: "123",
    access: "fixture-new",
    host: "github.com",
  });
  await assert.rejects(commit({ type: "oauth", access: "late" }), /Stale/);
  assert.equal(accounts[0]!.connectionId, first.connectionId);
  accounts = [];
  await assert.rejects(context.write({ type: "oauth", access: "late" }));
  assert.equal(accounts.length, 0);
});
