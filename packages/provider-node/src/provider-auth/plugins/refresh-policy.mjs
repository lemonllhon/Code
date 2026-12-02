// Entra 租户的 v2 令牌端点用于企业 IDE 授权；拒绝额外路径、查询、凭据或重定向目标。
export const kiroEntraTokenUrl =
  /^https:\/\/login\.microsoftonline\.com\/[a-z0-9.-]+\/oauth2\/v2\.0\/token$/i;

const BODY_LIMIT = 64 * 1024;

function qoderRefreshOrigin(authority) {
  const domain = authority?.dedicated || authority?.enterpriseHost;
  if (typeof domain !== "string" || !domain) return undefined;
  try {
    const origin = new URL("https://" + domain);
    if (
      origin.username ||
      origin.password ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash
    )
      return undefined;
    const at = origin.hostname.indexOf(".");
    if (
      authority?.dedicated &&
      at > 0 &&
      !/^[\d.]+$/.test(origin.hostname) &&
      !origin.hostname.includes(":")
    )
      origin.hostname = origin.hostname.slice(0, at) + "-openapi" + origin.hostname.slice(at);
    return origin.origin;
  } catch {
    return undefined;
  }
}

/** 固定源码中的令牌端点；用途由原始 URL/POST/刷新参数共同确定，不按错误文本猜测。 */
export function isPluginRefreshRequest(channel, input, init = {}, authority) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init.method ?? (input instanceof Request ? input.method : "GET");
  const accountOrigin = channel === "qoder-cn" ? qoderRefreshOrigin(authority) : undefined;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.origin !== accountOrigin) ||
    method.toUpperCase() !== "POST"
  )
    return false;
  const body = init.body;
  if (
    !(typeof body === "string" || body instanceof URLSearchParams) ||
    String(body).length > BODY_LIMIT
  )
    return false;
  const host = url.hostname,
    path = url.pathname;
  if (channel === "workbuddy" || channel === "workbuddy-ai") {
    const headers = new Headers(
      init.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    return (
      host === (channel === "workbuddy" ? "copilot.tencent.com" : "www.workbuddy.ai") &&
      path === "/v2/plugin/auth/token/refresh" &&
      !!headers.get("x-refresh-token")
    );
  }
  let value;
  try {
    value = JSON.parse(String(body));
  } catch {
    value = Object.fromEntries(new URLSearchParams(String(body)));
  }
  const refresh = value?.refresh_token ?? value?.refreshToken ?? value?.RefreshToken;
  if (typeof refresh !== "string" || !refresh) return false;
  const grant = value.grant_type ?? value.grantType;
  if (channel === "factory")
    return (
      host === "api.workos.com" &&
      path === "/user_management/authenticate" &&
      grant === "refresh_token"
    );
  if (channel === "cline")
    return host === "api.cline.bot" && path === "/api/v1/auth/refresh" && grant === "refresh_token";
  if (channel === "minimax-code" || channel === "minimax-code-global")
    return (
      host === (channel === "minimax-code" ? "account.minimax.cn" : "account.minimax.io") &&
      path === "/oauth2/token" &&
      grant === "refresh_token"
    );
  if (["qoder", "qoder-cn", "qoder-team"].includes(channel)) {
    const expected =
      channel === "qoder"
        ? host === "openapi.qoder.sh"
        : host === "openapi.qoder.com.cn" ||
          (channel === "qoder-cn" && /^[a-z0-9-]+-openapi\.vpc\.qoder\.com\.cn$/.test(host));
    // 专属域只从当前 Host grant 的安全投影扩展，不信任请求 header/正文自报的域。
    return (
      (expected || url.origin === accountOrigin) &&
      ["/api/v1/jobToken/refresh", "/api/v1/deviceToken/refresh"].includes(path)
    );
  }
  if (channel === "trae-cn" || channel === "trae-global")
    return (
      host === (channel === "trae-cn" ? "api.trae.cn" : "growsg-normal.trae.ai") &&
      path === "/cloudide/api/v3/trae/oauth/ExchangeToken"
    );
  if (channel === "kiro")
    return (
      (kiroEntraTokenUrl.test(url.href) &&
        grant === "refresh_token" &&
        typeof value.client_id === "string" &&
        !!value.client_id) ||
      (/^prod\.[a-z0-9-]+\.auth\.desktop\.kiro\.dev$/.test(host) && path === "/refreshToken") ||
      (/^oidc\.[a-z0-9-]+\.amazonaws\.com$/.test(host) &&
        path === "/token" &&
        grant === "refresh_token")
    );
  return false;
}
