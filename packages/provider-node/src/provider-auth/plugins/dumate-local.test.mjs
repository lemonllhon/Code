import assert from "node:assert/strict";
import test from "node:test";
import { createCipheriv } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dumateDataDir, readDuMateDesktop, sanitizeDuMateModels } from "./dumate-local.mjs";

test("DuMate paths support all Host platforms and explicit override", () => {
  assert.equal(
    dumateDataDir("darwin", {}, "/fixture"),
    join("/fixture", "Library", "Application Support", "qianfan-desktop-app"),
  );
  assert.equal(
    dumateDataDir("linux", { XDG_CONFIG_HOME: "/xdg" }, "/fixture"),
    join("/xdg", "qianfan-desktop-app"),
  );
  assert.equal(
    dumateDataDir("win32", { APPDATA: "C:/fixture" }),
    join("C:/fixture", "qianfan-desktop-app"),
  );
  assert.equal(dumateDataDir("win32", {}), undefined);
  assert.equal(dumateDataDir("linux", { DUMATE_USER_DATA_DIR: "/custom" }), "/custom");
});

test("DuMate metadata uses API IDs and strips secrets and executable config", () => {
  const models = sanitizeDuMateModels({
    alias: {
      id: "deepseek-v41-flash",
      limit: { context: 1000000, output: 384000 },
      modalities: { input: ["text", "image"] },
      api: "http://127.0.0.1:9000",
      apiKey: "fixture-secret",
      headers: { Authorization: "secret" },
    },
    "model-ocr": { limit: { context: 2, output: 1 } },
    embedding: { limit: { context: 2, output: 1 } },
    invalid: { id: "../../bad", limit: { context: 2, output: 1 } },
  });
  assert.deepEqual(Object.keys(models), ["deepseek-v41-flash"]);
  assert.equal(models["deepseek-v41-flash"].name, "alias");
  assert.equal(models["deepseek-v41-flash"].limit.context, 1000000);
  assert.equal(models["deepseek-v41-flash"].attachment, true);
  assert.deepEqual(models["deepseek-v41-flash"].reasoningEfforts, ["none", "low", "high", "max"]);
  assert.doesNotMatch(JSON.stringify(models), /secret|127\.0\.0\.1|apiKey|Authorization/);
});

test("DuMate encrypted desktop import is read-only and refuses identity switches", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-dumate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 7),
    iv = Buffer.alloc(12, 3);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(
      JSON.stringify([{ name: "bce-sessionid", value: "fixture", domain: ".baidu.com" }]),
    ),
    cipher.final(),
  ]);
  const auth = JSON.stringify({
    activeProfileId: "active",
    accountProfiles: [
      { profileId: "other", bceAccountId: "wrong" },
      { profileId: "active", bceAccountId: "fixture-account", displayName: "Fixture" },
    ],
    cookies: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64"),
  });
  await writeFile(join(directory, "auth.json"), auth);
  await writeFile(join(directory, ".cookie-key"), key);
  const catalogDir = join(directory, "qianfan_desk_xdg", "fixture-account", "config", "opencode");
  await mkdir(catalogDir, { recursive: true });
  await writeFile(
    join(catalogDir, "opencode.json"),
    JSON.stringify({
      provider: {
        QianfanPersonalQuota: {
          apiKey: "must-not-import",
          models: { alias: { id: "real-id", limit: { input: 1000, output: 100 } } },
        },
      },
    }),
  );
  const result = await readDuMateDesktop({ directory });
  assert.equal(result.accountId, "fixture-account");
  assert.equal(result.catalog["real-id"].name, "alias");
  assert.equal(await readFile(join(directory, "auth.json"), "utf8"), auth);
  await assert.rejects(
    readDuMateDesktop({ directory, expectedAccountId: "different" }),
    /account.*changed/i,
  );
  await writeFile(
    join(directory, "auth.json"),
    JSON.stringify({
      accountProfiles: [{ bceAccountId: "a" }, { bceAccountId: "b" }],
      cookies: JSON.parse(auth).cookies,
    }),
  );
  await assert.rejects(readDuMateDesktop({ directory }), /active.*account/i);
});
