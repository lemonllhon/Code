// Site-scoped adaptation of pinned plugins/zcode's credential format; vendor/LICENSE applies.
import { createDecipheriv, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

const bases = {
  zai: "https://api.z.ai/api/anthropic",
  bigmodel: "https://open.bigmodel.cn/api/anthropic",
};
const text = (v) => (typeof v === "string" ? v.trim() : "");
const identity = (channel, state) =>
  text(state.userId)
    ? `zcode:${JSON.stringify([channel, text(state.userId), text(state.org) || text(state.loc?.org), text(state.project) || text(state.loc?.project)])}`
    : "";
const changed = () =>
  Object.assign(new Error("ZCode sign-in changed. Detect this account again."), {
    signIn: "expired",
  });
function sameAccount(channel, grant, saved, current) {
  if (text(saved.org) !== text(current.org) || text(saved.project) !== text(current.project))
    return false;
  const expected =
    text(grant.identityKey) ||
    identity(channel, { ...saved, userId: text(saved.userId) || text(grant.accountId) });
  if (expected) return expected === identity(channel, current);
  // 旧快照没有稳定身份时只认相同调用凭据，不把新发现的用户当成原账号。
  const before = text(saved.token) || text(saved.key) || text(saved.jwt) || text(grant.access);
  const after = text(current.token) || text(current.key) || text(current.jwt);
  return Boolean(before) && before === after;
}
async function json(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}
function decrypt(key, value) {
  if (typeof value !== "string" || !value.startsWith("enc:v1:")) return "";
  try {
    const parts = value.slice(7).split(".");
    if (parts.length !== 3) return "";
    const [iv, tag, data] = parts.map((p) => Buffer.from(p, "base64url"));
    const cipher = createDecipheriv("aes-256-gcm", key, iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}
export async function readZCodeLocal(channel, options = {}) {
  if (!(channel in bases)) throw new Error("Unsupported ZCode site");
  const home = options.home ?? homedir();
  let seed = options.seed ?? process.env.ZCODE_CREDENTIAL_SECRET;
  if (!seed) {
    let name;
    try {
      name = userInfo().username;
    } catch {
      // 无可读用户名时回退为空串，凭据派生仍可由平台与 home 唯一确定。
      name = "";
    }
    seed = `zcode-credential-fallback:${process.platform}:${home}:${name.slice(name.lastIndexOf("\\") + 1)}`;
  }
  const key = createHash("sha256").update(seed).digest();
  const directory = join(home, ".zcode", "v2");
  const [store, settings] = await Promise.all([
    json(join(directory, "credentials.json")),
    json(join(directory, "setting.json")),
  ]);
  if (!store || typeof store !== "object" || Array.isArray(store)) return null;
  const decode = (value) => {
    if (typeof value === "string" && value.startsWith("enc:v2:os:")) options.onProtected?.();
    return decrypt(key, value);
  };
  const read = (name) => decode(store[name]);
  let apiKey = "";
  for (const [name, value] of Object.entries(store)) {
    if (!name.includes(":coding-plan:") || !name.endsWith(":api-key")) continue;
    if ((name.includes(":bigmodel-") ? "bigmodel" : "zai") !== channel) continue;
    const candidate = decode(value);
    if (candidate.includes(".")) {
      apiKey = candidate;
      break;
    }
  }
  let info;
  try {
    info = JSON.parse(read(`oauth:${channel}:user_info`) || "{}");
  } catch {
    // 用户资料 JSON 损坏时按空资料继续，其余凭据字段仍可使用。
    info = {};
  }
  const profileIdOf = (raw, fam) => {
    if (!raw || typeof raw !== "object") return "";
    if (
      typeof raw.id === "string" &&
      typeof raw.username === "string" &&
      typeof raw.displayName === "string"
    )
      return raw.id.trim();
    if ((fam === "zai" || fam === "zai_cn") && typeof raw.user_id === "string")
      return raw.user_id.trim();
    return (
      text(raw.user_id) ||
      (typeof raw.id === "number" ? String(raw.id) : text(raw.id)) ||
      text(raw.email)
    );
  };
  let user = text(info?.email) || text(info?.name) || text(info?.user_id);
  let userId = profileIdOf(info, channel);
  let locationIds = userId ? [userId] : [];
  const selected = settings?.providerFamilyConnectionSelections?.[channel];
  let org = "";
  let project = "";
  if (selected?.kind === "team-coding-plan") {
    org = text(selected.organizationId);
    project = text(selected.projectId);
  } else if (!selected) {
    const legacy = text(settings?.modelProviderFamilySelectedKeys?.[channel]);
    const prefix = `team-plan:builtin:${channel}-coding-plan:`;
    if (legacy.startsWith(prefix)) {
      const parts = legacy.slice(prefix.length).split(":");
      if (parts.length === 3)
        try {
          [org, project] = parts.slice(1).map(decodeURIComponent);
        } catch (_badLegacyEncoding) {
          // 旧字段含非法百分号编码时保留空 org/project，不影响其余凭据读取。
          void _badLegacyEncoding;
        }
    }
  }
  const jwt = text(
    channel === "zai" ? read("zcodejwttoken") : decrypt(key, store.zcodejwttoken),
  ).replace(/^Bearer /, "");
  let token = text(read(`oauth:${channel}:access_token`));
  // 原因：ZCode 4.x 国内登录（oauth:active_provider=zai_cn）将原始用户 profile 存于 oauth:zai_cn:user_info（主键 user_id），
  // 关联 BigModel 业务令牌存于 oauth:linked_bigmodel 且仅在 linked.userId 精确匹配当前用户时有效（plugins f5075c3b0）。
  if (!token && channel === "bigmodel" && text(read("oauth:active_provider")) === "zai_cn") {
    let cnInfo;
    let linked;
    try {
      cnInfo = JSON.parse(read("oauth:zai_cn:user_info") || "null");
    } catch {
      // 国内用户资料 JSON 损坏时保持 null，跳过关联账号复用。
      cnInfo = null;
    }
    try {
      linked = JSON.parse(read("oauth:linked_bigmodel") || "null");
    } catch {
      // 关联账号 JSON 损坏时保持 null，跳过关联账号复用。
      linked = null;
    }
    const cnId = profileIdOf(cnInfo, "zai_cn");
    const linkedToken = text(linked?.accessToken);
    if (linkedToken && cnId && String(linked?.userId ?? "").trim() === cnId) {
      token = linkedToken;
      userId = text(linked?.customerId) || cnId;
      locationIds = [text(linked?.customerId), cnId].filter(Boolean);
      user = text(cnInfo?.email) || text(cnInfo?.name) || cnId;
    }
  }
  const base = bases[channel];
  // 不能让另一站的优先key/团队选择覆盖当前channel；不更改进程环境或外部文件。
  if (org && project && token && !(channel === "bigmodel" && token === jwt))
    return { site: channel, base, key: "", token, org, project, jwt, user, userId };
  // ZCode 3.16 只保存个人项目 key 的位置；严格限定本站和当前账号，不采纳文件内任意 origin。
  if (!apiKey && token && userId) {
    for (const name of Object.keys(store)) {
      const prefix = "project-key-location:v1:";
      if (!name.startsWith(prefix)) continue;
      let at, loc;
      try {
        at = JSON.parse(decodeURIComponent(name.slice(prefix.length)));
        loc = JSON.parse(read(name));
      } catch {
        continue;
      }
      if (
        !Array.isArray(at) ||
        at[1] !== channel ||
        !locationIds.includes(String(at[2])) ||
        at[3] !== null ||
        String(at[4]) !== "1"
      )
        continue;
      const org = text(loc?.organizationId),
        project = text(loc?.projectId),
        apiKeyId = text(loc?.apiKeyId);
      if (!org || !project || !apiKeyId) continue;
      let origin = new URL(base).origin;
      const adoptAllowedOrigin = () => {
        const url = new URL(at[0]);
        const domain = channel === "zai" ? "z.ai" : "bigmodel.cn";
        if (
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          (url.hostname === domain || url.hostname.endsWith("." + domain))
        )
          origin = url.origin;
      };
      try {
        adoptAllowedOrigin();
      } catch (_invalidOriginUrl) {
        // 端点 URL 非法或含凭据时保留 base 的 origin，不覆盖为不可信来源。
        void _invalidOriginUrl;
      }
      return {
        site: channel,
        base,
        key: "",
        token,
        loc: { origin, org, project, apiKeyId },
        jwt: channel === "zai" ? jwt : "",
        user,
        userId,
      };
    }
  }
  if (!apiKey && !(channel === "zai" && jwt)) return null;
  return { site: channel, base, key: apiKey, jwt: channel === "zai" ? jwt : "", user, userId };
}
export async function resolveZCodeLocal(channel, grant, options) {
  if (!(channel in bases) || grant?.type !== "oauth") return grant;
  let state;
  try {
    state = JSON.parse(grant.refresh || "{}");
  } catch {
    return grant;
  }
  if (!["zcode", "zcode-channel"].includes(state.source)) return grant;
  if (state.site && state.site !== channel) throw changed();
  const own = await readZCodeLocal(channel, options);
  // 跟随凭据续期不能跟随换账号/组织/项目，否则旧connection的用量会被归到新身份。
  if (own && !sameAccount(channel, grant, state, own)) throw changed();
  const next = own
    ? { device: state.device, plan: state.plan, ...own, source: "zcode-channel" }
    : { ...state, source: "zcode-channel", site: channel };
  return {
    ...grant,
    access: next.key || next.token || next.jwt || grant.access || "",
    refresh: JSON.stringify(next),
  };
}
export function zcodeLocalChallenge(channel, options) {
  return {
    method: "auto",
    instructions:
      "Follows renewed credentials for this ZCode account and team. Detect again after switching account or team; keeps the imported snapshot if ZCode signs out.",
    async callback() {
      let protectedStore = false;
      const own = await readZCodeLocal(channel, {
        ...options,
        onProtected: () => {
          protectedStore = true;
        },
      });
      if (!own && protectedStore)
        return {
          type: "failed",
          code: "OAUTH_ZCODE_KEYSTORE_PROTECTED",
          error:
            "ZCode protects this sign-in with the system key store. Choose browser authorization for this account.",
        };
      if (!own)
        return {
          type: "failed",
          code: "OAUTH_LOCAL_SIGNIN_MISSING",
          error: "ZCode has no signed-in account for this site",
        };
      const identityKey = identity(channel, own);
      return {
        type: "success",
        access: own.key || own.token || own.jwt || "",
        refresh: JSON.stringify({ ...own, source: "zcode-channel" }),
        expires: 0,
        ...(own.userId ? { accountId: own.userId } : {}),
        ...(identityKey ? { identityKey } : {}),
      };
    },
  };
}
