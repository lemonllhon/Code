import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAccountProviderConfigSnapshot, ProviderConfigMap } from "@lcode/provider";
import type { ICredentialService } from "#src/domains/providers/credential/credential.js";
import { ProviderAccountStorage } from "./providerAccountStorage.js";
import { createProviderAccountsSource } from "./providerAccountsSource.js";
import { modelSchema } from "./providerAccountStoreSchema.js";

test("ProviderAccountStorage stat cache avoids repeat credential loads and fails closed on restore marker", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-acct-storage-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const credFile = join(dir, "credentials.json");
  const lockPath = join(dir, "oauth-provider-accounts");
  await writeFile(credFile, "v1", "utf8");

  const model = modelSchema.parse({
    id: "m1",
    name: "Model One",
    protocol: "openai-responses",
    baseURL: "https://fixture.invalid",
  });
  let storeJson = JSON.stringify({
    version: 1,
    accounts: [
      {
        connectionId: randomUUID(),
        channelId: "workbuddy",
        displayName: "Demo",
        enabled: true,
        generation: 1,
        models: [model],
        grant: { type: "oauth", accessToken: "secret" },
      },
    ],
  });
  let loadCalls = 0;
  const credentials = {
    load: async () => {
      loadCalls += 1;
      return storeJson;
    },
    save: async (_key: string, value: string) => {
      storeJson = value;
      await writeFile(credFile, `written-${Date.now()}`, "utf8");
    },
  } as unknown as ICredentialService;

  const storage = new ProviderAccountStorage(credentials, lockPath, credFile);
  const baseSnapshot = createAccountProviderConfigSnapshot("builtin-1", ProviderConfigMap.empty());
  const source = createProviderAccountsSource(
    {
      read: async () => baseSnapshot,
      refresh: async () => baseSnapshot,
      onDidChange: () => () => {},
    },
    {
      readAccounts: () => storage.readPublic(),
      readAccountsSnapshot: () => storage.readPublicSnapshot(),
      channelName: () => "WorkBuddy",
      onDidChange: () => ({ dispose() {} }),
    },
  );

  const first = await source.read();
  assert.equal(loadCalls, 1);
  // 未发生变更时，二次读取直接命中双层缓存（零 credentials.load，返回同一投影对象）。
  const second = await source.read();
  assert.equal(loadCalls, 1);
  assert.strictEqual(second, first);

  // 外部更新 credentials.json 后 stat 签名变化，必须自动失效并重读。
  await writeFile(credFile, "v2-updated-length", "utf8");
  const third = await source.read();
  assert.equal(loadCalls, 2);
  assert.equal(third.revision, first.revision);

  // 显式 refresh 绕过投影缓存，始终重新读取。
  await source.refresh("explicit");
  assert.equal(loadCalls, 3);

  // 出现 provider-backup-restore.json 未完成恢复标记时，必须立刻绕过缓存并按原屏障 fail-closed 报错。
  await writeFile(join(dir, "provider-backup-restore.json"), "{}", "utf8");
  await assert.rejects(
    () => source.read(),
    /Unfinished provider restore requires recovery before reading or editing configuration/,
  );
});
