import { count, endpoint } from "./quota-fact-rules.mjs";

const object = (value) => value && typeof value === "object" && !Array.isArray(value);

/** Only fixed quota endpoints become bounded operation-local component keys. */
export function quotaComponentEndpoint(channel, input) {
  let url;
  try {
    url = new URL(input instanceof Request ? input.url : String(input));
  } catch {
    return;
  }
  if (url.protocol !== "https:") return;
  const path = url.pathname;
  if (channel === "cline" && url.hostname === "api.cline.bot") {
    if (path === "/api/v1/users/me") return { key: "cline-balance", contract: "cline-identity" };
    if (/^\/api\/v1\/users\/[^/]+\/balance$/.test(path))
      return { key: "cline-balance", contract: "cline" };
  }
  const miniMaxHost =
    channel === "minimax-code"
      ? "agent.minimaxi.com"
      : channel === "minimax-code-global"
        ? "agent.minimax.io"
        : undefined;
  if (
    url.hostname === miniMaxHost ||
    (channel === "minimax-code" && url.hostname === "agent.minimax.cn")
  ) {
    // workspace 只是会员来源候选；后续会员成功可恢复候选失败，反向不能吞掉会员读取失败。
    if (path === "/matrix/api/v1/user/get_user_extra_info")
      return { key: "minimax-membership", contract: "minimax-workspace" };
    if (path === "/matrix/api/v1/commerce/get_membership_info")
      return { key: "minimax-membership", contract: "minimax-membership" };
  }
  if (channel === "mimo-app") {
    if (/^mimo-server-(sgp|ru|in)\.xiaomimimo\.com$/.test(url.hostname)) {
      if (path === "/api/user/xiaomi/subscription/self")
        return { key: "mimo-app-plan", contract: "mimo-app-plan" };
      if (path === "/api/user/usage") return { key: "mimo-app-usage", contract: "mimo" };
    }
    if (url.hostname === "platform.xiaomimimo.com") {
      if (path === "/api/v1/tokenPlan/detail")
        return { key: "mimo-token-plan", contract: "mimo-token-plan" };
      if (path === "/api/v1/tokenPlan/usage")
        return { key: "mimo-token-usage", contract: "mimo-token" };
    }
  }
  // 复用数字事实的端点白名单，不能从路径片段或任意业务 code 猜测额度失败。
  const key = endpoint(channel, input);
  if (key)
    return {
      key,
      contract:
        key === "cline"
          ? "cline"
          : key.startsWith("workbuddy")
            ? key
            : key === "zcode"
              ? "zcode"
              : "json",
    };
}

/** Endpoint contracts inspect a consumed body, but retain only outcome/boolean facts. */
export function quotaComponentOutcome(component, raw) {
  if (!object(raw)) return { outcome: "failed" };
  const { contract } = component;
  if (contract === "cline" || contract === "cline-identity") {
    if ("success" in raw && !raw.success) return { outcome: "failed" };
    // 用户资料只是余额候选来源，成功资料不能清掉所有余额候选的失败。
    return { outcome: contract === "cline-identity" ? "candidate" : "ok" };
  }
  if (contract.startsWith("minimax-")) {
    if (
      (typeof raw.statusInfo?.code === "number" && raw.statusInfo.code !== 0) ||
      (typeof raw.base_resp?.status_code === "number" && raw.base_resp.status_code !== 0)
    )
      return { outcome: "failed" };
    return { outcome: contract === "minimax-workspace" ? "candidate" : "ok" };
  }
  if (contract.startsWith("mimo")) {
    const platform = contract.startsWith("mimo-token");
    if (platform ? raw.code !== 0 : raw.code != null && raw.code !== 0)
      return { outcome: "failed" };
    if (contract === "mimo-app-plan")
      return { outcome: "ok", active: Boolean(object(raw.data?.current)) };
    if (contract === "mimo-token-plan")
      return {
        outcome: "ok",
        active:
          typeof raw.data?.planName === "string" &&
          Boolean(raw.data.planName.trim()) &&
          raw.data.expired === false,
      };
  }
  if (contract.startsWith("workbuddy")) {
    const code = Number.parseInt(raw.code, 10) || 0;
    // 个人账号没有企业组件时固定接口返回 10001，属于缺席而非企业额度读取故障。
    if (contract === "workbuddy-enterprise" && code === 10001) return { outcome: "absent" };
    if (code !== 0) return { outcome: "failed" };
  }
  if (contract === "zcode") {
    const code = raw.code == null ? "" : String(raw.code);
    if (code && code !== "0" && code !== "200") return { outcome: "failed" };
  }
  return { outcome: "ok" };
}

export function quotaComponentsFailed(outcomes, result) {
  const app = outcomes.get("mimo-app-plan")?.active === true;
  const token = outcomes.get("mimo-token-plan")?.active === true;
  // 独立 API key 的可选查询不能把 App 主路径误报为失败；真实 fallback 由原 driver 明示。
  const tokenRoute = result.quotaBillingPath === "token-plan";
  for (const [key, state] of outcomes) {
    if (state.outcome !== "failed") continue;
    if (key.startsWith("mimo-token")) {
      if (!tokenRoute && (app || !token)) continue;
      // 平台先以 401 发起登录挑战，成功结果可能来自 /sts；原 hook 的完整 Token Plan
      // 窗口证明同一逻辑组件已恢复，不能让挑战响应遮住实际成功。
      if (
        result.windows?.some(
          (window) =>
            ["Token Plan", "Token Plan · API key"].includes(window.name) &&
            count(window.used) !== undefined,
        )
      )
        continue;
    }
    if (key === "mimo-app-usage" && tokenRoute) continue;
    return true;
  }
  return false;
}
