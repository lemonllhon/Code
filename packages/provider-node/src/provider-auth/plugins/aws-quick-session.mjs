import { createHash } from "node:crypto";
import { assertAwsQuickUrl } from "./aws-quick-network.mjs";

export function quickIdentity(session) {
  const tenant = assertAwsQuickUrl(session.tenant_url).origin;
  assertAwsQuickUrl("wss://" + session.ws_host, true);
  const info = session.user_info ?? {};
  // 厂商不同读取路径会改变邮箱大小写；身份仍按 tenant/account 隔离，不能重复建同一账号。
  const email =
    typeof (info.email || session.email) === "string"
      ? (info.email || session.email).trim().toLowerCase()
      : "";
  const who = email || info.user_arn || session.actor_arn || info.user_name;
  if (!who || !session.jwt)
    throw new Error("Amazon Quick did not return a verified account identity");
  return (
    "quick:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          tenant,
          String(info.aws_account_id || session.aws_account_id || "").trim(),
          who,
        ]),
      )
      .digest("hex")
  );
}

// 同一 Host 账号的设备标识必须跨刷新/Worker 重建稳定；仅作为协议 UUID，不新建磁盘状态。
export function quickDeviceId(accountId) {
  const hash = createHash("sha256")
    .update("lcode-quick-device:" + accountId)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function quickGrant(session, source = "oauth", expected) {
  const accountId = quickIdentity(session);
  if (expected && expected !== accountId)
    throw Object.assign(
      new Error("Amazon Quick account changed; connect the current account again"),
      { signIn: "expired" },
    );
  const { jwt, usable_until, tokens = {} } = session;
  // 只保存协议需要的字段，尤其不能把桌面 _raw 中的轮换凭据一并复制到 Host。
  const details = Object.fromEntries(
    [
      "provider",
      "stage",
      "tenant_url",
      "ws_host",
      "actor_arn",
      "aws_account_id",
      "account_name",
      "email",
      "display_name",
      "region",
      "user_info",
      ...(source === "oauth" ? ["client", "discovery"] : []),
    ]
      .filter((key) => session[key] !== undefined)
      .map((key) => [key, session[key]]),
  );
  const { refresh_token, ...tokenDetails } = tokens;
  if (details.user_info)
    details.user_info = Object.fromEntries(
      ["email", "user_name", "display_name", "user_arn", "aws_account_id"]
        .filter((key) => typeof details.user_info[key] === "string")
        .map((key) => [key, details.user_info[key]]),
    );
  return {
    type: "oauth",
    accountId,
    displayName: session.email || session.display_name || undefined,
    access: jwt,
    refresh: source === "oauth" ? refresh_token || "" : "",
    expires: Number(usable_until) * 1000 || 0,
    source,
    quickSession: {
      ...details,
      device_id: quickDeviceId(accountId),
      tokens: source === "oauth" ? tokenDetails : {},
    },
    metadata: {
      account: session.email || session.display_name || session.account_name || "Amazon Quick",
    },
  };
}

export function sessionFromQuickGrant(grant) {
  if (!grant?.quickSession || !grant.access)
    throw Object.assign(new Error("Amazon Quick session missing; sign in again"), {
      signIn: "expired",
    });
  const session = {
    ...grant.quickSession,
    jwt: grant.access,
    usable_until: Math.floor(Number(grant.expires) / 1000),
    tokens: { ...grant.quickSession.tokens, refresh_token: grant.refresh },
  };
  if (quickIdentity(session) !== grant.accountId)
    throw new Error("Amazon Quick stored identity does not match this account");
  return session;
}

export function quickDiscovery(value) {
  if (!value?.trim()) return undefined;
  const url = new URL(value.trim());
  const get = (...keys) => keys.map((key) => url.searchParams.get(key)).find(Boolean) || "";
  const discovery = {
    issuer_url: get("issuerUrl", "issuer_url"),
    tenant_url: get("tenantUrl", "tenant_url"),
    idc_region: get("idcRegion", "idc_region"),
    account: get("account"),
    idc_instance_id: get("idcInstanceId", "idc_instance_id"),
  };
  assertAwsQuickUrl(discovery.issuer_url);
  assertAwsQuickUrl(discovery.tenant_url);
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(discovery.idc_region))
    throw new Error("Invalid Amazon Quick region");
  return discovery;
}
