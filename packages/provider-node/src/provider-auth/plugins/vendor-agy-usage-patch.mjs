import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchAgyPerf } from "./vendor-agy-perf-patch.mjs";

/**
 * Antigravity CLI `usage.mjs` 补丁：
 * 1. CLI `/usage` 默认/上限超时放宽至 20s/25s（实机 macOS 正常耗时 10.6–11.3s，仍早于 Host 30s 超时）。
 * 2. 后台路由刷新（`!printOnly`）有本地 `present` 凭据时默认走纯 HTTP `readQuotaDirect`，
 *    401 时内存续期一次并重试，403/ineligible 投影 `agy_account_disabled` / `agy_verification_required`。
 * 3. 瞬态非认证失败由 Host `ProviderAccountQuotas` 作为唯一退避所有者调度，不再叠加 `usage.mjs` 内部 `held` 暗锁；
 *    仅确认认证失败保留 `noteDead`（present）或 `held`（非 present）防护。
 */
export function patchAgyUsage(path, source) {
  if (path !== "agy-cli/usage.mjs") return source;
  source = replacePinned(
    source,
    'import { cannotSignIn, isDead, noteDead, storedSignIn, storedToken } from "./signin.mjs"',
    'import { cannotSignIn, forgetStoredSignIn, isDead, noteDead, storedSignIn, storedToken } from "./signin.mjs"',
  );
  // 根因：实机 macOS 下 agy -p /usage 成功耗时长达 10.6–11.3s，15s 超时裕度过窄频繁误超时。
  // 修复依据：LCode Host ProviderAccountQuotas 超时为 30s，将 CLI 额度默认/上限放宽至 20s/25s，仍早于 Host 超时完成子树回收。
  source = replacePinned(
    source,
    "const DEFAULT_TIMEOUT_MS = 15_000\nconst MAX_TIMEOUT_MS = 18_000 // Magpie bounds an auth.usage call to 20 seconds.",
    "const DEFAULT_TIMEOUT_MS = 20_000\nconst MAX_TIMEOUT_MS = 25_000",
  );
  // 根因：后台默认走 readQuotaDirect 后，本地未过期 access_token 若遇服务端提前失效/时钟偏移返回 401 不会自动续期，
  // 且 403 账号停用/验证拒绝缺少 agyReadIssue 投影。
  // 修复依据：遇到 401 且存在 refresh_token 时在本次读取内执行一次内存续期并重试，403/ineligible 复用 agyReadIssue 保持状态一致。
  source = replacePinnedRegion(
    source,
    "  let access = text(token.access_token)",
    '  return call("retrieveUserQuotaSummary", { project })',
    `  let access = text(token.access_token)
  let renewed = false
  const renew = async () => {
    if (!text(token.refresh_token)) throw new UsageError("agy's stored sign-in has expired.")
    const res = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token.refresh_token, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }).toString(),
      signal: timed(),
    })
    let fresh
    try { fresh = JSON.parse(await res.text()) } catch {}
    access = res.ok ? text(fresh?.access_token) : ""
    if (!access && (res.status === 400 || res.status === 401) && fresh?.error === "invalid_grant") {
      throw new UsageError("agy's stored sign-in no longer works.", { kind: "auth" })
    }
    if (!access) throw new UsageError("agy's stored sign-in couldn't be renewed.")
    renewed = true
  }
  const ends = Date.parse(token.expiry ?? "")
  if (!access || Number.isFinite(ends) && ends > 0 && ends - now() < 2 * 60 * 1000) {
    await renew()
  }
  const base = (text(env.CLOUD_CODE_URL) || CODE_ASSIST).replace(/\\/+$/, "")
  const headers = {
    "User-Agent": quotaUserAgent(version, text(sign.auth_method)),
    Authorization: "Bearer " + access,
    "Content-Type": "application/json",
    "Accept-Encoding": "gzip",
  }
  const directAccountIssue = (status, reply) => {
    const issue = agyReadIssue(agyRefusal(reply))
    if (issue) return issue
    if (status === 403 && /This\\s+service\\s+has\\s+been\\s+disabled\\s+in\\s+this\\s+account\\s+for\\s+violation\\s+of\\s+Terms\\s+of\\s+Service\\./i.test(reply)) {
      return "agy_account_disabled"
    }
    if (status === 403 && /\\bVALIDATION_REQUIRED\\b/i.test(reply)) {
      return "agy_verification_required"
    }
    return ""
  }
  const call = async (method, body) => {
    let res = await fetchFn(\`\${base}/v1internal:\${method}\`, { method: "POST", headers, body: JSON.stringify(body), signal: timed() })
    let reply = await res.text()
    if (res.status === 401 && !renewed && text(token.refresh_token)) {
      await renew()
      headers.Authorization = "Bearer " + access
      res = await fetchFn(\`\${base}/v1internal:\${method}\`, { method: "POST", headers, body: JSON.stringify(body), signal: timed() })
      reply = await res.text()
    }
    if (res.status !== 200) {
      const issue = directAccountIssue(res.status, reply)
      if (issue) throw new UsageError(issue, { kind: "account" })
      throw new UsageError(\`Antigravity's \${method} answered \${res.status}.\`)
    }
    try { return JSON.parse(reply) } catch { throw new UsageError(\`Antigravity's \${method} answered with no JSON.\`) }
  }
  const load = await call("loadCodeAssist", { metadata: { ideType: "ANTIGRAVITY" } })
  let project = companion(load?.cloudaicompanionProject)
  if (!project && load?.gcpManaged !== true && (text(sign.auth_method) || "consumer") === "consumer") project = CONSUMER_PROJECT
  if (!project) {
    const why = text((load?.ineligibleTiers ?? []).find(x => text(x?.reasonMessage))?.reasonMessage)
    const issue = directAccountIssue(403, why)
    if (issue) throw new UsageError(issue, { kind: "account" })
    throw new UsageError(why ? \`Antigravity names no project for this account (\${why.slice(0, 300)})\` : "Antigravity names no project for this account.")
  }
  `,
  );
  source = replacePinned(source, "  direct = false,", "  direct = false, printOnly = false,");
  source = replacePinned(
    source,
    'if (failure.kind !== "auth" && refusedEligibility(said)',
    'if (!printOnly && failure.kind !== "auth" && refusedEligibility(said)',
  );
  // 仅用于无法记入 noteDead 的非 present 认证失败防护；瞬态非认证失败由 Host ProviderAccountQuotas 独占退避。
  source = replacePinned(
    source,
    "const BACKOFF_FIRST_MS = 10 * 60 * 1000\nconst BACKOFF_MOST_MS = 6 * 60 * 60 * 1000",
    "const BACKOFF_FIRST_MS = 60 * 1000\nconst BACKOFF_MOST_MS = 30 * 60 * 1000",
  );
  source = replacePinned(
    source,
    "...fetchOptions } = options",
    "query = fetchUsage, ...fetchOptions } = options",
  );
  source = replacePinned(
    source,
    "  return async () => {\n    let stored",
    "  return async ({printOnly = false, signal} = {}) => {\n    signal?.throwIfAborted()\n    let stored",
  );
  source = replacePinned(
    source,
    "    if (held && held.key === key && now() < held.until) {",
    "    if (!printOnly && held && held.key === key && now() < held.until) {",
  );
  // 根因：原先仅在 access_token 剩不足 2 分钟时才走 readQuotaDirect，其余 96% 时间每 60s TTL 到期都会同步拉起 11–15s 的 agy -p /usage 子进程阻塞推理。
  // 修复依据：后台路由刷新（!printOnly）只要本地已有可用凭据即默认走纯 HTTP readQuotaDirect（复用 --version 缓存免子进程）；显式 printOnly 刷新仍保留 CLI 路径。
  source = replacePinned(
    source,
    'const direct = stored?.state === "present" && stored.canRenew && stored.expiresAt > 0 && stored.expiresAt - now() < 2 * 60 * 1000',
    'const direct = !printOnly && stored?.state === "present"',
  );
  source = replacePinnedRegion(
    source,
    "      if (!pending.has(agy))",
    "      held = null",
    `      // Host 合并同一账号的显式刷新。不同取消域各自拥有子进程。
      const reading = signal ?? JSON.stringify([agy, key, printOnly])
      if (!pending.has(reading)) {
        const work = query(agy, { ...fetchOptions, direct, printOnly, signal }).finally(() => {
          if (pending.get(reading) === work) pending.delete(reading)
        })
        pending.set(reading, work)
      }
      const result = { ...structuredClone(await pending.get(reading)), signIn: saidExpired ? "renewed" : "kept" }
`,
  );
  source = replacePinned(
    source,
    "      held = null\n      saidExpired = false",
    "      held = null\n      saidExpired = false\n      if (printOnly) forgetStoredSignIn()",
  );
  // 根因：代理/网络抖动导致 agy -p /usage 空输出超时且本地 1h access_token 过期时，
  // 原逻辑将空输出超时误判为授权失效并永久 noteDead + 落盘 expired。
  // 修复依据：仅明确 auth 错误或超时输出含登录提示词时才标记失效，空输出超时按瞬态错误处理。
  source = replacePinned(
    source,
    `      const auth = error?.kind === "auth" || error?.kind === "timeout" && stored?.state === "present" && stored.expired &&
        (!output.trim() || SIGN_IN_TALK.test(withoutDiagnostics(output)))`,
    `      const auth = error?.kind === "auth" || error?.kind === "timeout" && stored?.state === "present" && stored.expired &&
        SIGN_IN_TALK.test(withoutDiagnostics(output))`,
  );
  // 根因：usage.mjs 的 60s→30m held 退避与 Host ProviderAccountQuotas 的 1s→30s 退避形成双层状态机冲突，
  // 路由重试全在 ~100ms 撞墙且 printOnly 手动刷新失败会把后台锁墙翻倍至 120s+，把单次超时放大为数分钟 503 route-cooling 死锁。
  // 修复依据：瞬态非认证失败由 Host ProviderAccountQuotas 作为唯一退避所有者调度；仅非 present 的确定性认证失败保留 held 防护。
  source = replacePinned(
    source,
    `      const n = held?.key === key ? held.n + 1 : 1
      held = { key, n, until: now() + backoff(n), error: message, auth }
      if (auth) saidExpired = true
      return { windows: [], error: message, signIn: auth ? "expired" : "kept" }`,
    `      if (auth) {
        const n = held?.key === key ? held.n + 1 : 1
        held = { key, n, until: now() + backoff(n), error: message, auth }
        saidExpired = true
      }
      return { windows: [], error: message, signIn: auth ? "expired" : "kept" }`,
  );
  // 新版 CLI 提供独立额度子命令，避免手动查看时进入模型提示模式。
  source = replacePinned(
    source,
    'const result = await run(agy, ["-p", "/usage",',
    'const [major, minor, patch] = versionText.split(".").map(Number)\n    const usageCommand = printOnly && (major > 1 || major === 1 && (minor > 5 || minor === 5 && patch >= 22))\n    const result = await run(agy, usageCommand ? ["usage", "--output-format", "json"] : ["-p", "/usage",',
  );
  return patchAgyPerf(path, source);
}
