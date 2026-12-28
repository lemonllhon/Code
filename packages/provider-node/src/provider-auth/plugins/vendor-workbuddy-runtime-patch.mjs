import { patchWorkBuddyCarryover } from "./vendor-workbuddy-carryover-patch.mjs";
import { patchWorkBuddyDecember18 } from "./vendor-workbuddy-1218-patch.mjs";
import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

// 单次发送不能依赖厂商在 400 后再次发包来补角色分隔。只识别 CLI 实际生成的
// Read 图片投影，并核对相邻工具批次的来源，避免改写普通用户上传的图片。
const READ_IMAGE_TAIL = String.raw`
function hasReadImageTail(chat) {
  const messages = chat?.messages
  if (chat?.model !== "auto" || !Array.isArray(messages)) return false
  let index = messages.length - 1
  while (index >= 0 && messages[index]?.role === "user") index--
  if (messages[index]?.role !== "tool") return false
  const parts = messages[index + 1]?.content
  if (!Array.isArray(parts) || parts[0]?.type !== "text" ||
      parts[0].text !== "Tool result media from Read:" ||
      parts[1]?.type !== "image_url" || typeof parts[1].image_url?.url !== "string" ||
      !parts[1].image_url.url.startsWith("data:image/")) return false
  const ids = new Set()
  while (index >= 0 && messages[index]?.role === "tool") {
    const result = messages[index--]
    if (result.tool_call_id && typeof result.content === "string" &&
        /^\[Attached image\/[\w.+-]+: Read image\]$/.test(result.content)) ids.add(result.tool_call_id)
  }
  const caller = messages[index]
  return caller?.role === "assistant" && Array.isArray(caller.tool_calls) &&
    caller.tool_calls.some(call => call?.function?.name === "Read" && ids.has(call.id))
}
`;

// 11133 的 msg 通常只有通用标题。只从正式错误字段提取类别，避免把厂商回显的工具参数和提示词转发给 CLI。
const PARAMETER_REJECTION = String.raw`
  if (isRequestRejection && res.status === 400 && codes.includes(11133) && !channelDenied && !systemRequired) {
    const ext = at?.extError ?? v?.extError
    const fields = [ext?.param, v?.extError?.param, at?.param, v?.param].filter(value => typeof value === "string" && value.trim()).map(value => value.trim())
    const field = fields[0]
    const reason = typeof ext?.message === "string" && ext.message.trim() ? ext.message.trim() : message?.trim() ?? ""
    const param = field ?? reason
    // 仅严格的上限句式可以交回 Runner 现有的单次输出预算收敛逻辑。字段冲突、嵌套参数和非整数都不能触发。
    const limit = /^(max_tokens|max_completion_tokens):\s*(?:(?:input |value )?(?:must|should) be (?:at most|less than or equal to)|maximum is)\s+([1-9]\d{0,8})\.?$/i.exec(reason)
    let detail = "服务端未指明不兼容的字段。" + (readImageTail ? "本次请求包含 Read 返回的图片。" : "")
    const conflictingLimit = limit && [message, at?.msg, at?.message, v?.msg, v?.message, v?.extError?.message]
      .some(value => typeof value === "string" && value.trim() && value.trim() !== reason && !/^invalid request parameters\.?$/i.test(value.trim()))
    if (conflictingLimit || fields.some(value => value !== field)) detail = "服务端未指明唯一的出错字段。"
    else if (limit && (!field || field === limit[1]) && (renamedBudget === undefined ||
      (limit[1] === "max_tokens" && Number(limit[2]) < renamedBudget))) {
      detail = (renamedBudget === undefined ? limit[1].toLowerCase() : "max_completion_tokens") + ": maximum is " + limit[2]
    }
    else if (!field && /^(?:prompt|input) is too long\b/i.test(reason)) detail = "输入超过上下文窗口（prompt is too long）。"
    else if (/^tools?(?:\[|\.|:|\s|$)/i.test(param)) detail = "请检查工具定义和参数格式。"
    else if (/^messages?(?:\[|\.|:|\s|$)/i.test(param)) detail = "请检查消息内容和格式。"
    else if (/^(?:max_tokens|max_completion_tokens)\b/i.test(param)) detail = "请检查输出长度设置。"
    else if (/^reasoning_effort\b/i.test(param)) detail = "请检查推理强度设置。"
    else if (/^tool_choice\b/i.test(param)) detail = "请检查工具选择设置。"
    else if (/^service_tier\b/i.test(param)) detail = "请检查速度档位设置。"
    const requestId = [at?.request_id, at?.requestId, v?.request_id, v?.requestId, at?.data?.requestId, v?.data?.requestId]
      .find(value => typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value))
    return again(JSON.stringify({ error: {
      code: 11133, type: "invalid_request_error", request_id: requestId,
      message: "WorkBuddy 拒绝了请求参数（11133）。" + detail
    } }))
  }`;

// Chat 发包将 max_completion_tokens 改写成 max_tokens，Runner 只接受与原请求一致的上限。
// 在现有解析对象上核验改名前后的值，仅把数字沿本次调用传给错误处理，避免跨请求误归因。
function patchWorkBuddyBudgetAlias(source) {
  source = replacePinned(
    source,
    "    let changed = systemOn(chat)",
    `    const original = chat.max_completion_tokens
    const onlyCompletion = Number.isSafeInteger(original) && original > 0 &&
      chat.max_tokens === undefined && chat.max_output_tokens === undefined
    let changed = systemOn(chat)`,
  );
  source = replacePinned(
    source,
    "    return { body, chat, names: fit.names, changed }",
    `    const renamedBudget = onlyCompletion && changed && chat.max_completion_tokens === undefined &&
      chat.max_tokens === original ? original : undefined
    return { body, chat, names: fit.names, changed, renamedBudget }`,
  );
  source = replacePinned(
    source,
    "let chat, changed, names\n            ;({ body, chat, changed, names } = prepared(body, native))",
    "let chat, changed, names, renamedBudget\n            ;({ body, chat, changed, names, renamedBudget } = prepared(body, native))",
  );
  source = replacePinned(
    source,
    "if (res.status >= 400) return explained(res)",
    "if (res.status >= 400) return explained(res, completion ? renamedBudget : undefined, readImageTail)",
  );
  return replacePinned(
    source,
    "async function explained(res) {",
    "async function explained(res, renamedBudget, readImageTail) {",
  );
}

export function patchWorkBuddyRuntime(source) {
  source = patchWorkBuddyBudgetAlias(source);
  source = replacePinned(
    source,
    "function replyAfterToolsOn(b) {",
    READ_IMAGE_TAIL + "function replyAfterToolsOn(b) {",
  );
  source = replacePinned(
    source,
    "if (!native && endsAfterTools.has(model) && replyAfterToolsOn(chat)) changed = true",
    `const readImageTail = completion && hasReadImageTail(chat)
            if (!native && (readImageTail || endsAfterTools.has(model)) && replyAfterToolsOn(chat)) changed = true`,
  );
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
${PARAMETER_REJECTION}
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
