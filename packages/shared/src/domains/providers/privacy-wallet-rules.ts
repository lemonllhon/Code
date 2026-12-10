// Native adaptation of Magpie internal/redact/crypto.go at 023a5637350bfc21020d486c7703fc2a23be366e (MIT).
import { sha256 } from "@noble/hashes/sha2.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { privacyBip39English } from "./privacy-bip39-english.js";
import type { PrivacyMatch } from "./privacy-rules.js";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(value: string): Uint8Array {
  let n = 0n;
  for (const c of value) n = n * 58n + BigInt(B58.indexOf(c));
  const hex = n.toString(16).padStart(Math.ceil(n.toString(16).length / 2) * 2, "0");
  const bytes = n ? hex.match(/../gu)!.map((v) => parseInt(v, 16)) : [];
  return Uint8Array.from([...Array(value.match(/^1*/u)![0].length).fill(0), ...bytes]);
}
function checked(value: string): Uint8Array | undefined {
  const bytes = base58(value),
    payload = bytes.subarray(0, -4);
  const checksum = sha256(sha256(payload));
  if (bytes.length < 5 || !bytes.subarray(-4).every((b, i) => b === checksum[i])) return;
  return payload;
}
function seedPair(bytes: Uint8Array): boolean {
  return (
    bytes.length === 64 &&
    ed25519.getPublicKey(bytes.subarray(0, 32)).every((b, i) => b === bytes[i + 32])
  );
}
function stellar(value: string): boolean {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...value].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const bytes = Uint8Array.from(bits.match(/.{8}/gu)!.map((v) => parseInt(v, 2)));
  if (bytes.length !== 35 || bytes[0] !== 144) return false;
  let crc = 0;
  for (const byte of bytes.subarray(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 65535;
  }
  return bytes[33] === (crc & 255) && bytes[34] === crc >> 8;
}

export function findPrivacyWallets(text: string): PrivacyMatch[] {
  const spans: PrivacyMatch[] = [];
  let candidates = 0;
  const scan = (
    pattern: RegExp,
    kind: string,
    valid: (value: string, start: number) => boolean = () => true,
  ) => {
    for (const match of text.matchAll(pattern)) {
      if (++candidates > 20_000) throw new Error("Privacy wallet budget exceeded");
      const value = match[0],
        start = match.index!,
        end = start + value.length;
      if (
        /[\p{L}\p{N}_]/u.test(text[start - 1] ?? "") ||
        /[\p{L}\p{N}_]/u.test(text[end] ?? "") ||
        !valid(value, start)
      )
        continue;
      spans.push({ start, end, value, kind });
    }
  };
  scan(/[1-9A-HJ-NP-Za-km-z]{51,112}/gu, "WALLET", (value) => {
    if (value.length === 51 || value.length === 52) {
      const p = checked(value);
      return !!p && (p.length === 33 || (p.length === 34 && p[33] === 1));
    }
    if (/^[xyztuvYZUV]prv/u.test(value) && value.length === 111)
      return checked(value)?.length === 78;
    return value.length >= 85 && value.length <= 88 && seedPair(base58(value));
  });
  scan(/\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){63}\s*\]/gu, "WALLET", (value) => {
    const bytes = value.slice(1, -1).split(",").map(Number);
    return bytes.every((v) => v >= 0 && v <= 255) && seedPair(Uint8Array.from(bytes));
  });
  scan(/ed25519:[1-9A-HJ-NP-Za-km-z]{85,88}/gu, "WALLET", (value) =>
    seedPair(base58(value.slice(8))),
  );
  scan(/S[A-Z2-7]{55}/gu, "WALLET", stellar);
  scan(
    /(?:suiprivkey1[0-9a-z]{58}|(?:ed25519|secp256k1)-priv-0x[0-9a-fA-F]{64}|nsec1[02-9ac-hj-np-z]{58}|AGE-SECRET-KEY-1[0-9A-Z]{58}|secret-extended-key-(?:main|test)1[0-9a-z]{150,320})/gu,
    "WALLET",
  );
  scan(/0x[0-9a-f]{56,64}|[0-9a-f]{64}/giu, "WALLET", (_value, start) => {
    const before = text
      .slice(Math.max(0, start - 48), start)
      .split(/\r?\n/u)
      .at(-1)!;
    const cue = [
      ...before.matchAll(
        /priv|secret|signer|signing|deployer|wallet|(?<![a-z])pk(?![a-z])|私钥|私鑰|秘密鍵|개인키|비밀키/giu,
      ),
    ].at(-1);
    return (
      !!cue &&
      !/hash|sha|digest|sum|pub|addr|tx|fingerprint|^[_ -]*id\b/iu.test(
        before.slice(cue.index! + cue[0].length),
      )
    );
  });
  for (const cue of text.matchAll(
    /(?:seed|mnemonic|phrase|recovery|助记词|助記詞|シード|ニーモニック|시드|니모닉)[^a-z\r\n]{0,24}/giu,
  )) {
    if (++candidates > 20_000) throw new Error("Privacy wallet budget exceeded");
    const start = cue.index! + cue[0].length;
    const words = [...text.slice(start, start + 400).matchAll(/[a-z]{3,8}/giu)];
    let count = 0,
      end = start;
    for (const word of words) {
      const at = start + word.index!;
      if (!/^[\t ]*$/u.test(text.slice(end, at)) || !privacyBip39English.has(word[0].toLowerCase()))
        break;
      count++;
      end = at + word[0].length;
    }
    const length = [25, 24, 21, 18, 15, 12].find((n) => count >= n);
    if (length) {
      const stop = start + words[length - 1]!.index! + words[length - 1]![0].length;
      spans.push({ start, end: stop, value: text.slice(start, stop), kind: "MNEMONIC" });
    }
  }
  return spans;
}
