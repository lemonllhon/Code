import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchMiniMaxCheckin } from "./vendor-minimax-checkin-patch.mjs";
import { patchCurrentProvider } from "./vendor-current-provider-patch.mjs";
import { patchMiMoQuotaBillingPath } from "./vendor-quota-semantics-patch.mjs";
import { patchOctoberProvider } from "./vendor-oauth-20261030-patch.mjs";
import { patchNovemberProvider } from "./vendor-november-patch.mjs";
import { patchZenWorkspace } from "./vendor-zen-workspace-patch.mjs";
import { patchRemainingProviders } from "./vendor-remaining-providers-patch.mjs";
import { patchAgy } from "./vendor-agy-patch.mjs";
import { patchAgyPrompt } from "./vendor-agy-prompt-patch.mjs";
import { patchCursorToolContinuation } from "./vendor-cursor-tool-continuation-patch.mjs";
import { patchAwsQuick } from "./vendor-aws-quick-patch.mjs";

/** 固定源码先验证哈希；新版已吸收的 schema/images/prompt 修复不再注入旧分支。 */
export function applyProviderCompatibility(path, source) {
  source = source.replaceAll("\r\n", "\n");
  if (path.startsWith("aws-quick/")) return patchAwsQuick(path, source);
  if (path.startsWith("agy-cli/")) return patchAgyPrompt(path, patchAgy(path, source));
  source = patchRemainingProviders(path, source);
  source = patchCursorToolContinuation(path, source);
  if (path === "dumate/index.mjs") {
    // 原插件的全局 Magpie 快照/同步桌面读取由 LCode 的异步、账号隔离 owner 取代。
    source = replacePinned(source, 'import { loadModels } from "./models.mjs"', "");
    source = replacePinned(source, "...loadModels({ stateDir: input.directory }),", "");
    source = replacePinnedRegion(
      source,
      "function readDesktopLogin() {",
      "// ---- Cookie helpers",
      'function readDesktopLogin() { throw new Error("DuMate desktop credentials are owned by the LCode Host adapter") }\n\n',
    );
    const redirect = "if (res.status >= 300 && res.status < 400) throw htmlSignInError()";
    if (source.split(redirect).length !== 3)
      throw new Error("Pinned DuMate console guards changed");
    // 控制台真实 HTTP 401 也是登录失效，不能被非 JSON/HTTP 分支降成服务故障。
    source = source.replaceAll(
      redirect,
      "if (res.status === 401 || (res.status >= 300 && res.status < 400)) throw htmlSignInError()",
    );
    source = replacePinned(
      source,
      '{ status: 502, headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" } },',
      '{ status: e?.signIn === "expired" ? 401 : 502, headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": e?.signIn === "expired" ? "expired" : "kept" } },',
    );
    source = replacePinned(
      source,
      'const cookieHeaderOf = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join("; ")',
      'const cookieHeaderOf = (cookies) => buildCookieHeader(cookies, "console.bce.baidu.com")',
    );
    // 上游 pending Promise 绑定首个请求的取消域；同账号并行请求只复用已完成 token。
    source = replacePinnedRegion(
      source,
      "async function fetchGatewayToken(cookieHeader) {",
      "// ---- Plugin",
      `async function fetchGatewayToken(cookieHeader) {
  const cached = tokenCache.get(cookieHeader)
  if (cached && Date.now() < cached.expiresAt - 5 * 60_000) return cached
  const result = await consoleGet("/api/dumate/app/token/get", cookieHeader)
  const token = String(result?.token ?? "")
  if (!token) throw new Error("DuMate 未返回 gateway token")
  const parsed = result?.expired_at ? Date.parse(result.expired_at) : NaN
  const next = { token, expiresAt: Number.isFinite(parsed) && parsed > Date.now() ? parsed : Date.now() + TOKEN_TTL_MS }
  tokenCache.set(cookieHeader, next)
  return next
}

`,
    );
    // 图标与本地模型由 LCode 原边界提供，不能在插件加载时同步读取真实桌面目录。
    source = replacePinned(
      source,
      "const pluginIcon = iconFromPluginDir() || iconFromDesktopApp() || iconFromBundle()",
      'const pluginIcon = ""',
    );
    // SDK 的 Cookie/代理凭据不能随 gateway token 发送给模型服务。
    source = replacePinned(
      source,
      'headers.delete("content-length")',
      'headers.delete("content-length")\n            for (const name of ["cookie", "proxy-authorization", "x-goog-api-key"]) headers.delete(name)',
    );
    return source;
  }
  source = patchNovemberProvider(path, source);
  source = patchZenWorkspace(path, source);
  if (path === "minimax/index.mjs") return patchMiniMaxCheckin(source);
  if (path === "mimo/index.mjs") return patchMiMoQuotaBillingPath(source);
  const october = patchOctoberProvider(path, source);
  if (october !== undefined) return october;
  const current = patchCurrentProvider(path, source);
  if (current !== undefined) return current;
  if (path !== "zen-free/tool-response.mjs") return source;
  // Zen Free 的工具重命名已升级；空 function 分片和 ID 占位仍需保留已有修复。
  source = replacePinned(
    source,
    'if (key === "name" || key === "arguments") {',
    'if (key === "name" || key === "arguments") {\n      if (value == null) continue;',
  );
  return replacePinned(
    source,
    "          if (fragment.function != null) appendFunction(value.function, fragment.function);",
    '          if (fragment.id == null || fragment.id === "") {\n            if (previous.id !== undefined) value.id = previous.id;\n            else delete value.id;\n          } else if (typeof fragment.id !== "string") throw new GuardError("Invalid upstream tool ID");\n          if (fragment.function != null) appendFunction(value.function, fragment.function);',
  );
}
