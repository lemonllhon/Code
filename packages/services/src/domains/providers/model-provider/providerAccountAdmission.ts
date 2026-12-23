import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { stableNativeAccountIdentity, type AuthGrant } from "@lcode/provider-node";
import type { ProviderAccountImportResult } from "@lcode/shared";
import type { StoredAccount } from "./providerAccountStoreSchema.js";
import { checkinRequiresAction } from "./providerAccountCheckinPolicy.js";

export function safeAccountLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text &&
    text.length <= 160 &&
    ![...text].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    !/bearer\s|(?:access|refresh)[_-]?token|https?:\/\//iu.test(text)
    ? text
    : undefined;
}
const explicitIdentity = (grant: AuthGrant, channel: string) => {
  const subject = stableNativeAccountIdentity(channel, grant);
  if (subject) return subject;
  // 企业域的显示名和邮箱会变；同 uid 也不能跨组织或专属域合并凭据。
  if (
    ["qoder", "qoder-cn", "qoder-team"].includes(channel) &&
    typeof grant.uid === "string" &&
    grant.uid.trim()
  ) {
    const realm = ["dedicated", "enterpriseHost", "vpc"].find(
      (key) => typeof grant[key] === "string" && grant[key].trim(),
    );
    return `${channel}:${JSON.stringify([grant.uid.trim(), typeof grant.orgId === "string" ? grant.orgId.trim() : "", realm ?? "public", realm ? String(grant[realm]).trim().toLowerCase() : ""])}`;
  }
  // WorkBuddy 的 accountId 是可变昵称；个人与企业令牌必须按稳定 uid/企业隔离，旧记录同样推导。
  if (
    (channel === "workbuddy" || channel === "workbuddy-ai") &&
    typeof grant.uid === "string" &&
    grant.uid.trim()
  )
    return `${channel}:${JSON.stringify([grant.uid.trim(), typeof grant.enterpriseId === "string" ? grant.enterpriseId.trim() : ""])}`;
  if (typeof grant.identityKey === "string" && grant.identityKey) return grant.identityKey;
  // Kiro 将同一邮箱的 Google/GitHub 登录视为独立账号；只按邮箱会覆盖另一套凭据和额度。
  const login =
    typeof grant.loginProvider === "string" ? grant.loginProvider.trim().toLowerCase() : "";
  if (channel === "kiro" && login && grant.accountId?.trim())
    return `kiro:${JSON.stringify([grant.accountId.trim(), login])}`;
  return undefined;
};
const sameCredential = (left: AuthGrant, right: AuthGrant) =>
  left.type === right.type &&
  Boolean(
    left.refresh
      ? left.refresh === right.refresh
      : left.type === "api" && left.key
        ? left.key === right.key
        : left.access && left.access === right.access,
  );

// 对象键顺序会因授权来源或读盘而变化，直接比较字符串会误撤销会话绑定。
// 按凭据库实际持久化的 JSON 值比较，保留数组顺序和 null，省略未保存的 undefined 字段。
function sameStoredGrant(left: AuthGrant, right: AuthGrant): boolean {
  const before = JSON.stringify(left);
  const after = JSON.stringify(right);
  return before === after || isDeepStrictEqual(JSON.parse(before), JSON.parse(after));
}

/** Called only inside the account storage mutation, so concurrent windows share the same dedupe. */
export function admitProviderAccount(
  accounts: StoredAccount[],
  channel: { id: string; name: string },
  grant: AuthGrant,
): Pick<ProviderAccountImportResult, "status" | "connectionId"> {
  const key = explicitIdentity(grant, channel.id);
  const workbuddy = channel.id === "workbuddy" || channel.id === "workbuddy-ai";
  const native = ["gemini", "copilot"].includes(channel.id);
  const matches = accounts.filter((account) => {
    if (account.channelId !== channel.id) return false;
    const stored = account.grant as AuthGrant;
    const storedKey = explicitIdentity(stored, channel.id);
    if (native) {
      const incomingSubject = stableNativeAccountIdentity(channel.id, grant);
      const storedSubject = stableNativeAccountIdentity(channel.id, stored);
      if (incomingSubject || storedSubject) {
        if (incomingSubject && storedSubject) return incomingSubject === storedSubject;
        // 旧邮箱或 login 可能被重新分配；只有同一私有凭据和同一 realm 才能补全旧身份。
        const proven = incomingSubject ? grant : stored,
          partial = incomingSubject ? stored : grant;
        return (
          sameCredential(grant, stored) &&
          stableNativeAccountIdentity(channel.id, {
            ...partial,
            nativeSubjectId: proven.nativeSubjectId ?? proven.accountId,
          }) === (incomingSubject ?? storedSubject)
        );
      }
    }
    // 旧accountId不是新的账号+组织复合key；只凭同一私有凭据升级，双方明确不同组织则不可合并。
    if (key && storedKey) return key === storedKey;
    if (workbuddy) {
      // 元数据不全的旧记录只允许相同凭据迁移；明确不同企业时，即使共用令牌也不能覆盖。
      if (
        typeof grant.enterpriseId === "string" &&
        typeof stored.enterpriseId === "string" &&
        grant.enterpriseId !== stored.enterpriseId
      )
        return false;
      return sameCredential(grant, stored);
    }
    if (!key && !storedKey && grant.accountId && stored.accountId)
      return grant.accountId === stored.accountId;
    if (grant.accountId && stored.accountId && grant.accountId !== stored.accountId) return false;
    return sameCredential(grant, stored);
  });
  const existing = (workbuddy || native) && matches.length !== 1 ? undefined : matches[0];
  if (existing) {
    const next = { ...grant };
    // 手工key重登可能不返回身份；同一凭据已确认的稳定身份不能因此丢失，造成下次轮换重复建号。
    for (const field of ["identityKey", "accountId"] as const)
      if (next[field] === undefined && typeof existing.grant[field] === "string")
        next[field] = existing.grant[field];
    if (
      native &&
      stableNativeAccountIdentity(channel.id, existing.grant) &&
      !stableNativeAccountIdentity(channel.id, next)
    ) {
      next.nativeSubjectId = existing.grant.nativeSubjectId ?? existing.grant.accountId;
      if (typeof existing.grant.accountId === "string") next.accountId = existing.grant.accountId;
    }
    const nextKey = explicitIdentity(next, channel.id);
    if (nextKey) next.identityKey = nextKey;
    // 同凭据的旧登录返回不完整元数据时，不能擦掉已经确认的登录方式。
    if (channel.id === "kiro" && next.loginProvider === undefined)
      next.loginProvider = existing.grant.loginProvider;
    if (workbuddy && next.uid === undefined)
      for (const field of ["uid", "enterpriseId", "enterpriseName"])
        if (existing.grant[field] !== undefined) next[field] = existing.grant[field];
    // 根因：账号已持久化 expired/error/阻塞签到时，原逻辑仅按 grant JSON 相等直接返回 exists，
    // 导致外部 CLI 托管凭据（如 antigravity-cli 静态占位 grant）重新授权无法清除失效状态与刷新目录。
    // 修复依据：存在失效/错误/阻塞签到时强制走 updated 路径重置状态；健康同 grant 保留 exists 避免误递增 routingEpoch。
    const needsRecovery =
      existing.authorizationStatus === "expired" ||
      existing.error !== undefined ||
      Boolean(existing.checkin && checkinRequiresAction(existing.checkin.result));
    if (!needsRecovery && sameStoredGrant(existing.grant, next))
      return { status: "exists", connectionId: existing.connectionId };
    // 同一身份的重新授权更新凭据，但保留connection、启停和用户别名，避免拆散统计归属。
    existing.grant = next;
    existing.generation++;
    existing.routingEpoch = (existing.routingEpoch ?? 0) + 1;
    delete existing.error;
    delete existing.authorizationStatus;
    // 新凭据已经提交后才清除确定性阻塞；自动开关和已领取事实仍归原账号所有。
    if (existing.checkin && checkinRequiresAction(existing.checkin.result))
      delete existing.checkin.result;
    return { status: "updated", connectionId: existing.connectionId };
  }
  const connectionId = randomUUID();
  accounts.push({
    connectionId,
    channelId: channel.id,
    displayName:
      safeAccountLabel(grant.displayName) ??
      safeAccountLabel(grant.email) ??
      `${channel.name} ${accounts.filter((a) => a.channelId === channel.id).length + 1}`,
    enabled: true,
    generation: 1,
    routingEpoch: 1,
    grant: key ? { ...grant, identityKey: key } : grant,
    models: [],
  });
  return { status: "added", connectionId };
}
