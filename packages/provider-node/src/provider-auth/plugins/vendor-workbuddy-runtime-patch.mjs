import { patchWorkBuddyCarryover } from "./vendor-workbuddy-carryover-patch.mjs";
import { patchWorkBuddyDecember18 } from "./vendor-workbuddy-1218-patch.mjs";
import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

export function patchWorkBuddyRuntime(source) {
  // 上游 #2108 已确认这两个型号恢复视觉能力；仍以账号目录的 supportsImages 为准。
  source = replacePinned(source, "noImages: /^glm-/", "noImages: /^(?:glm-5\\.3|glm-5\\.2)$/");
  // 只认续期端点明确的撤销证据；短暂 401 或 5xx 不注销账号。
  source = replacePinned(
    source,
    "const refreshRefused = (e) => e instanceof WBError && (e.status === 401 || /invalid_grant/i.test(e.message))",
    "const refreshRefused = (e) => e instanceof WBError && e.status === 401 && Number(e.code) === 12153 && /invalid_grant|refresh token revoked|token format error/i.test(e.message)",
  );
  source = replacePinned(
    source,
    "if (e?.bare) throw e\n    throw new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`)\n  }\n  const out = {}",
    'if (refreshRefused(e)) throw Object.assign(new Error("WorkBuddy refresh token revoked; sign in again"), {signIn:"expired"})\n    if (e?.bare) throw e\n    throw new Error(`WorkBuddy token refresh: ${e?.said ?? e?.message ?? e}`)\n  }\n  const out = {}',
  );
  source = replacePinned(
    source,
    "  } catch (e) {\n    if (a.access) return a",
    '  } catch (e) {\n    if (refreshRefused(e)) throw Object.assign(new Error("WorkBuddy refresh token revoked; sign in again"), {signIn:"expired"})\n    if (a.access) return a',
  );
  source = replacePinned(
    source,
    "  const lists = new Map()",
    `  const lists = new Map()
  const unavailable = new Map()
  const offlineKey = (a, id) => JSON.stringify([scopeOf(a), id])
  const activeModels = (a, models) => Object.fromEntries(Object.entries(models).filter(([id]) => {
    const key = offlineKey(a, id), until = unavailable.get(key)
    if (until > Date.now()) return false
    unavailable.delete(key)
    return true
  }))`,
  );
  source = replacePinned(
    source,
    "        let ms\n        try {\n          const a = await current(site, client, auth)",
    "        let ms, a\n        try {\n          a = await current(site, client, auth)",
  );
  const live =
    "return Object.fromEntries(onlyFree(ms).map((m) => [m.id, modelOf(site, provider, m)]))";
  if (source.split(live).length !== 3)
    throw new Error("WorkBuddy account model projections changed");
  source = source.replaceAll(
    live,
    "return activeModels(a, Object.fromEntries(onlyFree(ms).map((m) => [m.id, modelOf(site, provider, m)])))",
  );
  source = replacePinned(
    source,
    "            let res = await send(body)",
    String.raw`            let res = await send(body)
            if (model && res.ok) unavailable.delete(offlineKey(a, model))
            if (model && res.status === 400) {
              const text = await res.text()
              let refusal
              try { refusal = JSON.parse(text) } catch {}
              const offline = /^model \[([^\]]+)\] is offline\b/i.exec(refusal?.msg ?? "")
              if (String(refusal?.code) === "11166" && offline?.[1] === model) {
                unavailable.set(offlineKey(a, model), Date.now() + 7 * 86400000)
                if (unavailable.size > 512) unavailable.delete(unavailable.keys().next().value)
                return Response.json({error:{code:"model_not_found", message:refusal.msg, upstream_code:11166}}, {status:400})
              }
              res = new Response(text, {status:res.status, statusText:res.statusText, headers:res.headers})
            }`,
  );
  // 厂商自带模型的隐私声明与企业自定义模型不同，每次模型发送都按实际选中的模型建立。
  source = replacePinned(
    source,
    '              const conv = headers.get("X-Conversation-ID") ?? ""',
    `              if (completion) {
                if (/^custom(?:-local)?:/.test(model)) {
                  headers.delete("X-Private-Data")
                  headers.delete("X-Agent-Intent")
                } else headers.set("X-Private-Data", "true")
              }
              const conv = headers.get("X-Conversation-ID") ?? ""`,
  );
  source = patchWorkBuddyCarryover(source);
  source = patchWorkBuddyDecember18(source);
  // 非个人登录缺少企业 ID 时不能降为个人号，避免覆盖已有个人凭据与额度。
  source = replacePinned(
    source,
    '    return { id: own, name: "" }',
    '    if (!own) throw new Error("WorkBuddy enterprise identity unavailable; sign in again")\n    return { id: own, name: "" }',
  );
  source = replacePinned(
    source,
    '  return pick ? { id: pick.enterpriseId.trim(), name: name(pick) } : { id: "", name: "" }',
    '  if (!pick) throw new Error("WorkBuddy enterprise identity unavailable; sign in again")\n  return { id: pick.enterpriseId.trim(), name: name(pick) }',
  );
  source = replacePinned(
    source,
    'source: "desktop", accountId: d.name || site.name, uid: d.uid }',
    'source: "desktop", accountId: d.name || site.name, uid: d.uid, ...(d.enterpriseId ? { enterpriseId: d.enterpriseId } : {}) }',
  );
  source = replacePinned(
    source,
    "async function current(site, client, auth) {",
    `function hasDesktopIdentity(account) {
  const type = String(account?.type || "").trim().toLowerCase()
  return !!account?.uid && (!type || type === "personal" || !!String(account.enterpriseId || "").trim())
}
function sameDesktopIdentity(auth, current) {
  return !!auth?.uid && auth.uid === current?.uid && (auth.enterpriseId || "") === (current.enterpriseId || "")
}
async function current(site, client, auth) {`,
  );
  source = replacePinned(
    source,
    "    const acct = f.account",
    "    const acct = f.account\n    if (!hasDesktopIdentity(acct)) return null",
  );
  source = replacePinned(
    source,
    '  const k = site.id + "|" + d.uid',
    '  if (!sameDesktopIdentity(auth, d)) throw new Error("WorkBuddy desktop account changed; sign in again")\n  const k = JSON.stringify([site.id, d.uid, d.enterpriseId || ""])',
  );
  // 零奖励是明确事实；Number(null/空串) 不能替缺失字段制造零。
  source = source.replaceAll(
    "Number.isFinite(credit) && credit > 0",
    "Number.isFinite(credit) && credit >= 0",
  );
  source = replacePinned(
    source,
    "const credit = Number(status.today_credit ?? status.daily_credit)",
    "const credit = status.today_credit == null && status.daily_credit == null ? NaN : Number(status.today_credit ?? status.daily_credit)",
  );
  source = replacePinned(
    source,
    "const credit = Number(got?.credit)",
    'const credit = got?.credit == null || got.credit === "" ? NaN : Number(got.credit)',
  );
  source = replacePinned(
    source,
    'function attendChat(headers, chat, session, who = "") {',
    'function attendChat(headers, chat, session, who = "", hostTurn = "", hostSession = "") {',
  );
  source = replacePinned(
    source,
    "  const turn = turnParts(chat)",
    '  const turn = hostTurn ? ["host-turn:", hostTurn] : turnParts(chat)',
  );
  source = replacePinned(
    source,
    "let ids = attendChat(headers, chat, session, who)",
    'const hostTurn = headers.get("x-lcode-workbuddy-turn") || ""\n            headers.delete("x-lcode-workbuddy-turn")\n            const hostSession = headers.get("x-lcode-workbuddy-session") || ""\n            headers.delete("x-lcode-workbuddy-session")\n            let ids = attendChat(headers, chat, session, who, hostTurn, hostSession)',
  );
  // 新 Worker 的随机盐会让同一会话在重启后失去关联。只对 Host 签入的稳定作用域复用标识，账号与企业仍独立。
  source = replacePinned(
    source,
    "  return setIds(headers, ids, who)",
    "  if (hostSession) { ids.hostSession = hostSession; ids.hostTurn = hostTurn }\n  return setIds(headers, ids, who)",
  );
  source = replacePinned(
    source,
    'const own = (kind, base) => (who ? idFor(kind, [`account:${who}`, "|", base]) : base)',
    `const own = (kind, base) => {
    if (ids.hostSession && (kind === "conversation" || ids.hostTurn)) {
      return createHash("sha256").update(JSON.stringify([kind, who, ids.hostSession, kind === "turn" ? ids.hostTurn : ""])).digest("hex").slice(0, 32)
    }
    return who ? idFor(kind, ["account:" + who, "|", base]) : base
  }`,
  );
  // 不读取 Magpie 的外部账本；本地观测只由 Host 的既有 usage 服务提供。
  source = replacePinned(
    source,
    "const rows = await freeWindowRows(account, Date.now(), process.cwd(), process.env, homedir(), win)",
    "const rows = null",
  );
  source = replacePinnedRegion(
    source,
    'function withGrowth(site, chat, conv, was = "") {',
    "// ---- activity reports",
    "function withGrowth() { return false }\n\n",
  );
  source = replacePinnedRegion(
    source,
    "function reporting(site, a, t, res) {",
    "// stepOf is",
    "function reporting(site, a, t, res) { return res }\n\n",
  );
  source = replacePinned(
    source,
    'import { createGunzip, gzipSync } from "node:zlib"',
    'import { createGunzip, gzip } from "node:zlib"\nimport { promisify } from "node:util"\nconst gzipRequest = promisify(gzip)',
  );
  source = replacePinned(
    source,
    "function gzipped(completion, b) {",
    "async function gzipped(completion, b) {",
  );
  source = source.replaceAll("return gzipSync(", "return gzipRequest(");
  source = replacePinned(source, "const post = (b) => {", "const post = async (b) => {");
  source = replacePinned(
    source,
    "const z = gzipped(completion, b)",
    "const z = await gzipped(completion, b)",
  );
  // 401 仍可续期，但一份 Runner 许可不能借插件内部重发消耗第二次推理。
  source = replacePinned(
    source,
    "await res.body?.cancel().catch(() => {})\n              const r = await reissued",
    "const original = init?.routingSingleAttempt ? res : null\n              if (!original) await res.body?.cancel().catch(() => {})\n              const r = await reissued",
  );
  source = replacePinned(
    source,
    "ids = reattend(headers, ids, who, (who = scopeOf(a)))\n              const again = await post(b)",
    'ids = reattend(headers, ids, who, (who = scopeOf(a)))\n              if (original) return kept(original, "renewed")\n              const again = await post(b)',
  );
  source = replacePinned(
    source,
    "if (!r.a) return out(r.why, gone(a, r, invalidToken(res)), res)",
    "if (!r.a) { if (original) await original.body?.cancel().catch(() => {}); return out(r.why, gone(a, r, invalidToken(res)), res) }",
  );
  source = replacePinned(
    source,
    "if (res.status === 400 && !native) {",
    "if (!init?.routingSingleAttempt && res.status === 400 && !native) {",
  );
  source = replacePinned(
    source,
    "if (native && res.status >= 400)",
    "if (!init?.routingSingleAttempt && native && res.status >= 400)",
  );
  // 11128 也用于首条消息格式错误；只读厂商错误字段，避免把诊断元数据或通用文案当渠道限制。
  return replacePinnedRegion(
    source,
    "  const isRefused = REFUSED.test(text)",
    "\n  const headers = new Headers(res.headers)",
    `  const message = [
    at?.message, at?.msg, at?.data?.msg,
    typeof v?.error === "string" ? v.error : undefined, v?.msg, v?.data?.msg, v?.message
  ].find(value => typeof value === "string" && value.trim())
  const isRestricted = codes.includes(RESTRICTED_CODE) || RESTRICTED_TEXT.test(text)
  const isExhausted = !isRestricted && (codes.includes(14018) || EXHAUSTED_TEXT.test(text))
  const isRequestRejection = !isRestricted && !isExhausted && (res.status === 400 || res.status === 403)
  // 厂商常把具体原因放在 extError，顶层 msg 只有通用标题。只检查错误 envelope 的正式字段。
  const details = [message ?? (v ? "" : text), at?.extError?.message].filter(value => typeof value === "string")
  const channelDenied = isRequestRejection && details.some(value => /\\bunapproved channel\\b/i.test(value))
  const systemRequired = isRequestRejection && codes.includes(11128) &&
    details.some(value => /\\bfirst message is not (?:a )?system prompt\\b/i.test(value))
  if (!channelDenied && !systemRequired && !isRestricted && !isExhausted) return again(text)
  if (channelDenied || systemRequired) {
    const upstreamCode = codes.find(code => code === 11128 || code === 11004) ??
      codes.find(code => Number.isSafeInteger(code) && code > 0)
    const requestId = [at?.request_id, at?.requestId, v?.request_id, v?.requestId, at?.data?.requestId, v?.data?.requestId]
      .find(value => typeof value === "string" && value.trim())?.trim()
    const summary = channelDenied
      ? "WorkBuddy did not approve this request channel. Use a WorkBuddy-supported client or choose another configured provider."
      : "WorkBuddy requires a system prompt as the first Chat Completions message."
    const headers = new Headers(res.headers)
    headers.set("content-type", "application/json")
    headers.delete("content-length")
    headers.delete("content-encoding")
    headers.set("X-Magpie-Sign-In", "kept")
    headers.set("x-lcode-workbuddy-request-rejection", "true")
    return new Response(JSON.stringify({ error: {
      type: channelDenied ? "permission_error" : "invalid_request_error",
      code: channelDenied ? "workbuddy_channel_rejected" : "workbuddy_system_prompt_required",
      message: summary,
      upstream_code: upstreamCode,
      request_id: requestId?.slice(0, 256)
    } }), { status: res.status, statusText: res.statusText, headers })
  }
  const hint = isRestricted ? RESTRICTED_HINT : EXHAUSTED_HINT
  const msg = (message ?? text.trim()) + " — " + hint
  const type = isRestricted ? "permission_error" : "insufficient_quota"
  const errCode = isRestricted ? RESTRICTED_CODE : 14018`,
  );
}
