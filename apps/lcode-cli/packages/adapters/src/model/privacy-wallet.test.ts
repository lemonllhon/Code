import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import test from "node:test";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine } from "./privacy-engine.js";
import { replayFixture, request } from "./privacy-replay.fixture.js";

const policy = resolveProviderExecutionPolicy().privacy;
test("structured wallet keypair masks numeric bytes and restores its original tool type", async (t) => {
  const f = await replayFixture(t);
  const input = { keypair: [...pair], displayed: JSON.stringify([...pair]) };
  f.reply.generate = async (sent) => ({
    text: "ok",
    finishReason: "tool-calls",
    usage: {},
    toolCalls: sent.messages[0]!.toolCalls,
  });
  const result = await f.wrap().generateText({
    ...request,
    messages: [
      { role: "assistant", content: "", toolCalls: [{ id: "c", name: "fixture", input }] },
    ],
  });
  assert.ok(!JSON.stringify(f.calls[0]).includes(JSON.stringify([...pair])));
  assert.deepEqual(result.toolCalls![0]!.input, input);
  const engine = new PrivacyEngine(policy);
  const token = engine.maskArray([...pair]) as string;
  assert.deepEqual(PrivacyEngine.restore(policy, engine.snapshot()).restoreValue(token, true), [
    ...pair,
  ]);
});
const seed = Buffer.alloc(32, 7);
const privateKey = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
  format: "der",
  type: "pkcs8",
});
const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32);
const pair = Buffer.concat([seed, publicKey]);
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes: Uint8Array): string {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex")),
    result = "";
  while (n) {
    result = alphabet[Number(n % 58n)] + result;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b) break;
    result = "1" + result;
  }
  return result;
}
function checked(bytes: Buffer): string {
  const sum = createHash("sha256")
    .update(createHash("sha256").update(bytes).digest())
    .digest()
    .subarray(0, 4);
  return base58(Buffer.concat([bytes, sum]));
}
function crc(bytes: Buffer): number {
  let n = 0;
  for (const b of bytes) {
    n ^= b << 8;
    for (let i = 0; i < 8; i++) n = ((n << 1) ^ (n & 0x8000 ? 0x1021 : 0)) & 65535;
  }
  return n;
}
function base32(bytes: Buffer): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "",
    result = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  for (let i = 0; i < bits.length; i += 5)
    result += chars[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  return result;
}
const stellar = Buffer.concat([Buffer.from([144]), seed, Buffer.alloc(2)]);
stellar.writeUInt16LE(crc(stellar.subarray(0, 33)), 33);
const bip32 = Buffer.alloc(78, 7);
Buffer.from("0488ade4", "hex").copy(bip32);
const wif = checked(Buffer.concat([Buffer.from([128]), seed, Buffer.from([1])]));
const cases = [
  ["WIF", wif],
  ["BIP32", checked(bip32)],
  ["Solana", base58(pair)],
  ["Solana array", JSON.stringify([...pair])],
  ["NEAR", "ed25519:" + base58(pair)],
  ["Stellar", base32(stellar)],
  ["Sui", "suiprivkey1" + "q".repeat(58)],
  ["Aptos", "ed25519-priv-0x" + "ab".repeat(32)],
  ["Nostr", "nsec1" + "q".repeat(58)],
  ["age", "AGE-SECRET-KEY-1" + "Q".repeat(58)],
  ["Zcash", "secret-extended-key-main1" + "q".repeat(160)],
  ["EVM", "signer: 0x" + "cd".repeat(32)],
  ["seed", "mnemonic: " + Array.from({ length: 12 }, () => "abandon").join(" ")],
];
for (const [kind, source] of cases)
  test(`wallet ${kind} masks and cold-restores synthetic material`, () => {
    const engine = new PrivacyEngine(policy);
    const masked = engine.mask(source!);
    assert.notEqual(masked, source);
    assert.equal(PrivacyEngine.restore(policy, engine.snapshot()).restore(masked), source);
    assert.equal(new PrivacyEngine({ ...policy, secrets: false }).mask(source!), source);
  });
for (const source of [
  "0x" + "ab".repeat(32),
  "sha256: " + "ab".repeat(32),
  "wallet tx hash: 0x" + "ab".repeat(32),
  base58(publicKey),
  base58(Buffer.alloc(64, 9)),
  JSON.stringify(Array(64).fill(9)),
  "ed25519:" + base58(publicKey),
  wif.slice(0, -1) + (wif.endsWith("1") ? "2" : "1"),
  base32(stellar).slice(0, -1) + "A",
  "recovery: the public instructions explain how to restore the account with safe steps",
  Array(12).fill("abandon").join(" "),
])
  test("wallet false positive / invalid checksum is preserved", () =>
    assert.equal(new PrivacyEngine(policy).mask(source), source));
