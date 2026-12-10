import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, access, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AuthDriver, AuthGrant } from "@lcode/provider-node";
import { ProviderAccounts } from "./providerAccounts.js";
import { admitProviderAccount } from "./providerAccountAdmission.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function createIsolatedHomeFixture(stateRoot: string, homeId: string): Promise<string> {
  const dir = join(stateRoot, "lcode-agy-bridge", "accounts", homeId);
  const tokenDir = join(dir, ".gemini", "antigravity-cli");
  await mkdir(tokenDir, { recursive: true });
  await writeFile(
    join(tokenDir, "antigravity-oauth-token"),
    '{"token":{"access_token":"fixture"}}',
  );
  return dir;
}

test("admitProviderAccount forces update on antigravity-cli same-grant reauth and expired/error accounts while keeping healthy batch dedupe", () => {
  const accounts: StoredAccount[] = [];
  const agyChannel = { id: "antigravity-cli", name: "Antigravity CLI" };
  const agyGrant: AuthGrant = { type: "api", key: "agy", accountId: "user@example.test" };

  const added = admitProviderAccount(accounts, agyChannel, agyGrant);
  assert.equal(added.status, "added");
  accounts[0]!.authorizationStatus = "expired";
  accounts[0]!.error = "OAUTH_REAUTHORIZATION_REQUIRED";

  const reauth = admitProviderAccount(accounts, agyChannel, agyGrant);
  assert.equal(reauth.status, "updated");
  assert.equal(reauth.connectionId, added.connectionId);
  assert.equal(accounts[0]!.authorizationStatus, undefined);
  assert.equal(accounts[0]!.error, undefined);
  assert.equal(accounts[0]!.generation, 2);
  assert.equal(accounts[0]!.routingEpoch, 2);

  // When healthy, antigravity-cli same-grant stays "exists" so active routingEpoch is preserved
  // (driver handoff still happens in completeProviderAccountAuthorization).
  const reimportHealthy = admitProviderAccount(accounts, agyChannel, agyGrant);
  assert.equal(reimportHealthy.status, "exists");
  assert.equal(accounts[0]!.generation, 2);
  assert.equal(accounts[0]!.routingEpoch, 2);

  // Non-antigravity channels preserve "exists" when healthy, but recover via "updated" when expired/error.
  const otherChannel = { id: "factory", name: "Factory" };
  const otherGrant: AuthGrant = { type: "api", key: "k1", accountId: "factory-user" };
  admitProviderAccount(accounts, otherChannel, otherGrant);
  assert.equal(admitProviderAccount(accounts, otherChannel, otherGrant).status, "exists");

  accounts[1]!.authorizationStatus = "expired";
  const recovered = admitProviderAccount(accounts, otherChannel, otherGrant);
  assert.equal(recovered.status, "updated");
  assert.equal(accounts[1]!.authorizationStatus, undefined);
  assert.equal(accounts[1]!.generation, 2);
});

test("antigravity-cli same-grant reauthorization clears expired status, retires stale driver, and refreshes models", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-agy-reauth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = new Map<string, string>();
  let driverSeq = 0;
  const disposed: number[] = [];
  const modelRefreshes: number[] = [];
  let reportExpiredOnFirstModelCall = true;

  const service = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [{ id: "antigravity-cli", name: "Antigravity CLI" }],
    credentials: {
      load: async (key) => saved.get(key) ?? null,
      save: async (key, value) => {
        saved.set(key, value);
      },
      delete: async (key) => {
        saved.delete(key);
      },
    },
    factory: async (): Promise<AuthDriver> => {
      const id = ++driverSeq;
      return {
        methods: async () => [{ id: "0", label: "Import", type: "oauth" }],
        authorize: async () => ({
          method: "auto",
          complete: async () => ({ type: "api", key: "agy", accountId: "same@example.test" }),
        }),
        models: async (context) => {
          modelRefreshes.push(id);
          if (reportExpiredOnFirstModelCall) {
            reportExpiredOnFirstModelCall = false;
            await context.reportSignIn?.("expired");
            throw new Error("expired during first refresh");
          }
          return [
            {
              id: "gemini-4-neon",
              name: "Gemini 4",
              protocol: "anthropic-messages",
              baseURL: "https://agy.lcode.invalid/v1",
            },
          ];
        },
        fetch: async () => new Response("ok"),
        dispose: async () => {
          disposed.push(id);
        },
      };
    },
  });
  t.after(() => service.dispose());

  const firstAttempt = await service.startAuthorization({
    channelId: "antigravity-cli",
    methodId: "0",
  });
  const firstDone = await service.completeAuthorization(firstAttempt.attemptId, "");
  assert.equal(firstDone.status, "completed");
  const viewAfterFirst = await service.getView();
  assert.equal(viewAfterFirst.accounts.length, 1);
  assert.equal(viewAfterFirst.accounts[0]!.authorizationStatus, "expired");
  assert.equal(viewAfterFirst.accounts[0]!.models.length, 0);

  // Re-import the exact same static grant (same email): must clear expired, retire driver #1, adopt driver #2, and refresh models.
  const secondAttempt = await service.startAuthorization({
    channelId: "antigravity-cli",
    methodId: "0",
  });
  const secondDone = await service.completeAuthorization(secondAttempt.attemptId, "");
  assert.equal(secondDone.status, "completed");
  assert.equal(secondDone.connectionId, firstDone.connectionId);

  const viewAfterReauth = await service.getView();
  assert.equal(viewAfterReauth.accounts.length, 1);
  assert.equal(viewAfterReauth.accounts[0]!.authorizationStatus, undefined);
  assert.equal(viewAfterReauth.accounts[0]!.error, undefined);
  assert.equal(viewAfterReauth.accounts[0]!.models.length, 1);
  assert.equal(modelRefreshes.length, 2);
  assert.notEqual(modelRefreshes[0], modelRefreshes[1]);
  assert.ok(disposed.includes(modelRefreshes[0]!));
  assert.ok(!disposed.includes(modelRefreshes[1]!));

  // A third explicit re-import while already healthy keeps status="exists" (no unnecessary epoch bump),
  // yet still hands off the fresh driver and retires the previous healthy driver to clear in-memory backoff.
  const thirdAttempt = await service.startAuthorization({
    channelId: "antigravity-cli",
    methodId: "0",
  });
  const thirdDone = await service.completeAuthorization(thirdAttempt.attemptId, "");
  assert.equal(thirdDone.status, "completed");
  assert.equal(thirdDone.connectionId, firstDone.connectionId);
  assert.ok(disposed.includes(modelRefreshes[1]!));
});

test("multi-account antigravity-cli cleans up orphaned agyHome directories on reauth replacement and account removal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-agy-multi-"));
  const stateRoot = join(dir, "xdg-state");
  const previousXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateRoot;
  t.after(async () => {
    if (previousXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousXdg;
    await rm(dir, { recursive: true, force: true });
  });

  const saved = new Map<string, string>();
  const grantsQueue: AuthGrant[] = [
    {
      type: "api",
      key: "agy:aaaa1111",
      accountId: "second@example.test",
      metadata: { agyHome: "aaaa1111" },
    },
    {
      type: "api",
      key: "agy:bbbb2222",
      accountId: "third@example.test",
      metadata: { agyHome: "bbbb2222" },
    },
    {
      type: "api",
      key: "agy:cccc3333",
      accountId: "second@example.test",
      metadata: { agyHome: "cccc3333" },
    },
  ];
  const homeA = await createIsolatedHomeFixture(stateRoot, "aaaa1111");
  const homeB = await createIsolatedHomeFixture(stateRoot, "bbbb2222");
  const homeC = await createIsolatedHomeFixture(stateRoot, "cccc3333");

  const service = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [{ id: "antigravity-cli", name: "Antigravity CLI" }],
    credentials: {
      load: async (key) => saved.get(key) ?? null,
      save: async (key, value) => {
        saved.set(key, value);
      },
      delete: async (key) => {
        saved.delete(key);
      },
    },
    factory: async (): Promise<AuthDriver> => ({
      methods: async () => [{ id: "2", label: "Add another Google account", type: "oauth" }],
      authorize: async () => ({
        method: "auto",
        complete: async () => grantsQueue.shift()!,
      }),
      models: async () => [
        {
          id: "gemini-4-neon",
          name: "Gemini 4",
          protocol: "anthropic-messages",
          baseURL: "https://agy.lcode.invalid/v1",
        },
      ],
      fetch: async () => new Response("ok"),
    }),
  });
  t.after(() => service.dispose());

  // 1. Add secondary account second@example.test (aaaa1111) and third@example.test (bbbb2222).
  const a1 = await service.startAuthorization({ channelId: "antigravity-cli", methodId: "2" });
  const r1 = await service.completeAuthorization(a1.attemptId, "");
  const a2 = await service.startAuthorization({ channelId: "antigravity-cli", methodId: "2" });
  const r2 = await service.completeAuthorization(a2.attemptId, "");
  assert.notEqual(r1.connectionId, r2.connectionId);
  assert.equal((await service.getView()).accounts.length, 2);
  assert.equal(await exists(homeA), true);
  assert.equal(await exists(homeB), true);

  // 2. Re-authorize second@example.test with new agyHome cccc3333: old aaaa1111 must be deleted, bbbb2222 & cccc3333 kept.
  const a3 = await service.startAuthorization({ channelId: "antigravity-cli", methodId: "2" });
  const r3 = await service.completeAuthorization(a3.attemptId, "");
  assert.equal(r3.connectionId, r1.connectionId);
  assert.equal((await service.getView()).accounts.length, 2);
  assert.equal(await exists(homeA), false);
  assert.equal(await exists(homeB), true);
  assert.equal(await exists(homeC), true);

  // 3. Removing second@example.test deletes cccc3333 and keeps third@example.test (bbbb2222).
  await service.removeAccount(r1.connectionId!);
  assert.equal((await service.getView()).accounts.length, 1);
  assert.equal(await exists(homeC), false);
  assert.equal(await exists(homeB), true);
});

test("cancelled authorization rollback removes newly created isolated agyHome directory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-agy-cancel-"));
  const stateRoot = join(dir, "xdg-state");
  const previousXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateRoot;
  t.after(async () => {
    if (previousXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousXdg;
    await rm(dir, { recursive: true, force: true });
  });

  const saved = new Map<string, string>();
  const homeDir = await createIsolatedHomeFixture(stateRoot, "dddd4444");
  let attemptId = "";
  let cancelOnce = true;
  const service = new ProviderAccounts({
    lockPath: join(dir, "accounts"),
    channels: [{ id: "antigravity-cli", name: "Antigravity CLI" }],
    credentials: {
      load: async (key) => saved.get(key) ?? null,
      save: async (key, value) => {
        saved.set(key, value);
        if (cancelOnce && attemptId) {
          cancelOnce = false;
          await service.cancelAuthorization(attemptId);
        }
      },
      delete: async (key) => {
        saved.delete(key);
      },
    },
    factory: async (): Promise<AuthDriver> => ({
      methods: async () => [{ id: "2", label: "Add another Google account", type: "oauth" }],
      authorize: async () => ({
        method: "code",
        complete: async () => ({
          type: "api",
          key: "agy:dddd4444",
          accountId: "cancelled@example.test",
          metadata: { agyHome: "dddd4444" },
        }),
      }),
      models: async () => [],
      fetch: async () => new Response("ok"),
    }),
  });
  t.after(() => service.dispose());

  const attempt = await service.startAuthorization({ channelId: "antigravity-cli", methodId: "2" });
  attemptId = attempt.attemptId;
  await service.completeAuthorization(attempt.attemptId, "fixture-code");
  assert.equal((await service.getView()).accounts.length, 0);
  assert.equal(await exists(homeDir), false);
});
