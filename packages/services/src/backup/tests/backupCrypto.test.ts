import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  constants,
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from "node:crypto";
import { createBackupCrypto } from "../adapters/backupCrypto.js";

test("chunked archives remain readable by the original v2 decryptor", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "backup-chunks-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const crypto = createBackupCrypto(root, async () => pair);
  const value = {
    file: "a".repeat(65535) + "😀" + "b".repeat(2 * 1024 * 1024),
    text: '\u0000"\\\ud800',
  };
  const original = JSON.stringify;
  JSON.stringify = ((item: unknown, ...args: unknown[]) => {
    if (typeof item === "string") assert.ok(item.length <= 65536);
    assert.ok(
      !(
        item &&
        typeof item === "object" &&
        "data" in item &&
        typeof item.data === "string" &&
        item.data.length > 65536
      ),
      "the ciphertext envelope must not reach native stringify as one object",
    );
    return Reflect.apply(original, JSON, [item, ...args]);
  }) as typeof JSON.stringify;
  let bytes: Uint8Array;
  try {
    bytes = (await crypto.seal(value)).bytes;
  } finally {
    JSON.stringify = original;
  }
  const envelope = JSON.parse(Buffer.from(bytes).toString());
  const key = privateDecrypt(
    { key: pair.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(envelope.wrapped, "base64"),
  );
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
  decipher.setAAD(Buffer.from(`lcode-backup/v2:${envelope.keyId}`));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, "base64")),
    decipher.final(),
  ]);
  assert.equal(plaintext.toString(), original(value));
  assert.deepEqual(await crypto.open(bytes), value);
  const legacyKey = randomBytes(32);
  const legacyIv = randomBytes(12);
  const legacyCipher = createCipheriv("aes-256-gcm", legacyKey, legacyIv);
  legacyCipher.setAAD(Buffer.from(`lcode-backup/v2:${envelope.keyId}`));
  const legacyBytes = Buffer.from(
    original({
      version: 2,
      keyId: envelope.keyId,
      wrapped: publicEncrypt(
        { key: pair.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
        legacyKey,
      ).toString("base64"),
      iv: legacyIv.toString("base64"),
      data: Buffer.concat([legacyCipher.update(original(value)), legacyCipher.final()]).toString(
        "base64",
      ),
      tag: legacyCipher.getAuthTag().toString("base64"),
    }),
  );
  assert.deepEqual(await crypto.open(legacyBytes), value);
});
test("fresh computer imports encrypted recovery kit and authenticates archives", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "backup-key-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const keys = () =>
    generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
  const oldKeys = keys();
  const newKeys = keys();
  const old = createBackupCrypto(join(root, "old"), async () => oldKeys);
  const fresh = createBackupCrypto(join(root, "new"), async () => newKeys);
  const archive = await old.seal({ apiKey: "fixture-private" });
  await assert.rejects(fresh.open(archive.bytes), /authentication/);
  const kit = await old.exportKeys("fixture-password");
  assert.ok(!kit.includes("PRIVATE KEY"));
  await assert.rejects(fresh.importKeys(kit, "wrong"), /password/);
  await fresh.importKeys(kit, "fixture-password");
  assert.deepEqual(await fresh.open(archive.bytes), { apiKey: "fixture-private" });
  const thirdKeys = keys();
  const third = createBackupCrypto(join(root, "third"), async () => thirdKeys);
  await third.importKeys(await fresh.exportKeys("third-password"), "third-password");
  assert.deepEqual(await third.open(archive.bytes), { apiKey: "fixture-private" });
  const envelope = JSON.parse(Buffer.from(archive.bytes).toString());
  envelope.tag = Buffer.alloc(16).toString("base64");
  await assert.rejects(fresh.open(Buffer.from(JSON.stringify(envelope))), /authentication/);
});
