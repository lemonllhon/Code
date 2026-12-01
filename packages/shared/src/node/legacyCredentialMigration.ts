import { createHash } from "node:crypto";
import { homedir, platform, userInfo } from "node:os";
import {
  decryptCredentialPayload,
  LCODE_CREDENTIAL_PREFIX,
  type LCodeCredentialCipher,
} from "./lcodeCredentialCipher.js";

const LEGACY_PREFIX = "enc:v1:";

function legacyKeys(env: NodeJS.ProcessEnv): Buffer[] {
  let username = "unknown";
  try {
    username = userInfo().username;
  } catch {
    /* 与历史派生规则保持一致。 */
  }
  return [
    env.LCODE_CREDENTIAL_SECRET,
    env.LCODE_CREDENTIAL_SECRET?.trim(),
    `lcode-credential-fallback:${platform()}:${homedir()}:${username}`,
  ]
    .filter((secret): secret is string => Boolean(secret))
    .map((secret) => createHash("sha256").update(secret).digest());
}

/** 在原文件内升级可验证的历史 LCode 凭据。 */
export function migrateLegacyCredentialRecord(
  record: Record<string, unknown>,
  cipher: LCodeCredentialCipher,
  env: NodeJS.ProcessEnv,
): { record: Record<string, unknown>; changed: boolean } {
  const next = { ...record };
  let changed = false;
  let keys: Buffer[] | undefined;
  for (const [name, value] of Object.entries(record)) {
    if (typeof value !== "string") continue;
    if (value.startsWith(LCODE_CREDENTIAL_PREFIX)) {
      cipher.decrypt(value);
      continue;
    }
    if (name === "zcodejwttoken") continue;
    let plaintext = value;
    if (value.startsWith(LEGACY_PREFIX)) {
      keys ??= legacyKeys(env);
      const legacyPlaintext = tryDecryptLegacy(value, keys);
      if (legacyPlaintext === null) continue;
      plaintext = legacyPlaintext;
    } else if (value.startsWith("enc:")) {
      // 旧目录副本可能留下外来密文。保留其原值，避免阻断有效条目的读取和升级。
      continue;
    }
    next[name] = cipher.encrypt(plaintext);
    changed = true;
  }
  return { record: next, changed };
}

function tryDecryptLegacy(value: string, keys: readonly Buffer[]): string | null {
  for (const key of keys) {
    try {
      return decryptCredentialPayload(value.slice(LEGACY_PREFIX.length), key);
    } catch {
      /* 认证失败时仅尝试下一个明确的历史 key，不把坏密文当作明文。 */
    }
  }
  return null;
}
