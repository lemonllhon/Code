import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchQoderMessages } from "./vendor-qoder-session-patch.mjs";
import { patchKiroBonus } from "./vendor-kiro-bonus-patch.mjs";

/** 2026-10-24 固定升级后的本地边界；上游协议修复由原始快照提供，禁止重复注入旧补丁。 */
export function patchCurrentProvider(path, source) {
  if (path === "zcode/index.mjs") {
    // 显示名和返回顺序会随套餐命名改变；使用上游真实计划/权益/模型事实，防止换名重建额度资源。
    source = replacePinned(
      source,
      "    const w = { name: base, used: 0, _plan: str(owner.name), _spent: giftSpent(x) }",
      `    const w = { name: base, used: 0, _plan: str(owner.name), _spent: giftSpent(x) }
    const planIdentity = str(owner.user_plan_id) || str(x.user_plan_id) || str(owner.plan_id)
    if (planIdentity && (str(x.entitlement_id) || models.length)) {
      const identity = [planIdentity, str(x.plan_id), str(x.entitlement_id), [...models].map(m => m.toLowerCase()).sort()]
      w.id = "zcode-gift-" + createHash("sha256").update(JSON.stringify(identity)).digest("hex")
      w.stableId = true
      const periodStart = startNum(x.period_start), periodEnd = startNum(x.period_end)
      if (periodStart > 0 && periodEnd > periodStart) {
        w.instanceId = String(periodStart)
        w.resetMode = "fixed"
      }
    }`,
    );
    source = replacePinned(
      source,
      '  if (claimed.length) routes.delete(s.key + "\\0" + s.jwt)',
      '  const effects = claimed.length ? { quotaChanged: true, catalogChanged: true } : undefined\n  if (claimed.length) routes.delete(s.key + "\\0" + s.jwt)',
    );
    source = replacePinned(
      source,
      'return { outcome: "failed", message: said }',
      'return { outcome: "failed", error: effects ? "partial" : "request_failed", effects, message: said }',
    );
    source = replacePinned(
      source,
      'return { outcome: "captcha", message: said }',
      'return { outcome: "captcha", effects, message: said }',
    );
    source = replacePinned(
      source,
      'return { outcome: "claimed", message: said, until: recheck() }',
      // 新版 claimed 也安排重查；旧补丁若丢 until，会让晚到赠额又被全天缓存遮住。
      'return { outcome: "claimed", effects, message: said, until: recheck() }',
    );
    // 忙碌属于原 Runner 的预算；保留上游结构化 busy 响应，不能在 hook 内重发。
    return replacePinned(
      source,
      "if (!cap || i >= BUSY_WAITS.length)",
      "if (!cap || o.routingSingleAttempt || i >= BUSY_WAITS.length)",
    );
  }
  if (path === "kiro/index.mjs") {
    source = patchKiroBonus(source);
    // CreateResponse 也沿用上游 paced/区域回退；必须在等待、刷新和第二次 POST 前归还原失败。
    for (const [before, after] of [
      [
        "async function paced(a, body, signal) {",
        "async function paced(a, body, signal, singleAttempt = false) {",
      ],
      [
        "if (res.status !== 429 || n >= TRIES) return res",
        "if (singleAttempt || res.status !== 429 || n >= TRIES) return res",
      ],
      [
        "async function generate(creds, auth, req, signal, conversation) {",
        "async function generate(creds, auth, req, signal, conversation, singleAttempt = false) {",
      ],
      [
        "const first = await ask(creds, auth, req, model, budget, signal, conversation)",
        "const first = await ask(creds, auth, req, model, budget, signal, conversation, singleAttempt)",
      ],
      [
        "async function ask(creds, auth, req, model, budget, signal, conversation) {",
        "async function ask(creds, auth, req, model, budget, signal, conversation, singleAttempt = false) {",
      ],
      [
        "return paced(a, await kiroBody(req, model, a.profile, budget, conversation, a.scope, catalog), signal)",
        "return paced(a, await kiroBody(req, model, a.profile, budget, conversation, a.scope, catalog), signal, singleAttempt)",
      ],
      [
        "  if (res.status === 403) {\n    await res.body?.cancel()",
        "  if (!singleAttempt && res.status === 403) {\n    await res.body?.cancel()",
      ],
      [
        "    creds.spend(a.key, a.region)",
        "    creds.spend(a.key, a.region)\n    if (singleAttempt) return f",
      ],
      [
        "return generate(creds, (await getAuth()) ?? auth, req, init.signal, sessionOf(input, init))",
        "return generate(creds, (await getAuth()) ?? auth, req, init.signal, sessionOf(input, init), init.routingSingleAttempt === true)",
      ],
    ])
      source = replacePinned(source, before, after);
    // 新 pin 已包含旧 API Key 修复；Node 图片能力由 worker 注入，不伪装成 Bun。
    source = replacePinned(
      source,
      "const I = globalThis.Bun?.Image",
      "const I = globalThis.__lcodeKiroImage",
    );
    // PNG 保留透明度并继续缩小；不能把 JPEG 编码的字节谎报为 WebP。
    source = replacePinned(
      source,
      'const lossy = (quality) => (jpeg ? { format: "jpeg", opts: { quality } } : { format: "webp", opts: { quality } })',
      'const lossy = (quality) => (jpeg ? { format: "jpeg", opts: { quality } } : { format: "png", opts: { compressionLevel: 9 } })',
    );
    // 上游 hosted search 自行循环模型 POST；当前 Runner 尚未授予多轮许可。
    return replacePinned(
      source,
      "const budget = thinking(req, model)\n  const hosted = hostedSearch(req)",
      'const budget = thinking(req, model)\n  const hosted = hostedSearch(req)\n  if (hosted) return errorResponse(400, "Use LCode search tools for this provider")',
    );
  }
  if (path === "trae/index.mjs") {
    // 上游调试入口直接写 stderr；LCode 仍使用原脱敏日志/诊断 owner，不隐式开启额外落盘。
    source = replacePinned(
      source,
      'const traeDebug = () => !!process.env.MAGPIE_TRAE_DEBUG && process.env.MAGPIE_TRAE_DEBUG !== "0"',
      "const traeDebug = () => false",
    );
    // 企业席位拒绝不能自动改向个人积分；原 Runner 也没有授予第二次模型请求。
    source = replacePinned(
      source,
      "for (let round = 0; round < 2; round++)",
      "for (let round = 0; round < 1; round++)",
    );
    source = replacePinnedRegion(
      source,
      "              consoleRefused.add(who)",
      "            }\n            if (why",
      "              break\n",
    );
    return source;
  }
  if (path === "commandcode/index.mjs") return source;
  if (path === "workbuddy/index.mjs") {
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
      'function attendChat(headers, chat, session, who = "", hostTurn = "") {',
    );
    source = replacePinned(
      source,
      "  const turn = turnParts(chat)",
      '  const turn = hostTurn ? ["host-turn:", hostTurn] : turnParts(chat)',
    );
    source = replacePinned(
      source,
      "let ids = attendChat(headers, chat, session, who)",
      'const hostTurn = headers.get("x-lcode-workbuddy-turn") || ""\n            headers.delete("x-lcode-workbuddy-turn")\n            let ids = attendChat(headers, chat, session, who, hostTurn)',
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
  if (path === "grok/index.mjs") {
    source = replacePinned(
      source,
      "await remember(auth, c)\n              res = await send(c.key)",
      "await remember(auth, c)\n              if (init?.routingSingleAttempt) return kept(new Response(said, { status: res.status, headers: res.headers }))\n              res = await send(c.key)",
    );
    // 首字节失败要成为原 Runner 的 502，而不是空 200 或插件内第二次模型 POST。
    source = replacePinned(
      source,
      "function ended(res) {",
      'function ended(res, singleAttempt = false) {\n  if (singleAttempt) return new Response(JSON.stringify({ error: { type: "server_error", code: "upstream_response_incomplete", message: "Grok response ended before its first byte" } }), { status: 502, headers: { "content-type": "application/json" } })',
    );
    source = replacePinned(
      source,
      "async function cutRetry(res, again, { tries = STREAM_TRIES } = {}) {",
      "async function cutRetry(res, again, { tries = STREAM_TRIES, singleAttempt = false } = {}) {\n  if (singleAttempt) tries = 1",
    );
    source = source
      .replaceAll("return ended(res)", "return ended(res, singleAttempt)")
      .replaceAll("return ended(current)", "return ended(current, singleAttempt)");
    return replacePinned(
      source,
      "return next\n            }))",
      "return next\n            }, { singleAttempt: init?.routingSingleAttempt === true }))",
    );
  }
  if (path !== "qoder/index.mjs") return undefined;
  // 新版 nameless-call 回退会再发模型 POST；重试只能由原 Runner 统一准入。
  source = replacePinned(
    source,
    "if (f?.nameless && !renamed) {",
    "if (!init.routingSingleAttempt && f?.nameless && !renamed) {",
  );
  // 组件名允许由厂商定制；关系标记来自已固定的同单位聚合分支，不能靠显示名推断。
  source = replacePinned(
    source,
    "for (const p of turn) p.w.aside = true",
    "for (const p of turn) { p.w.aside = true; p.w.__lcodeSequentialCredits = true }",
  );
  source = patchQoderMessages(source);
  // 普通 schema 400 不能被文本猜测升级为 502，否则会诱发无效重试；只保留上游结构化代码分类。
  source = replacePinned(
    source,
    'if (UPSTREAM_FAILED.test(msg)) return { status: 502, message: msg, signIn: "" }',
    'if (status >= 500 && UPSTREAM_FAILED.test(msg)) return { status: 502, message: msg, signIn: "" }',
  );
  source = replacePinned(
    source,
    'const key = createHash("sha256").update(JSON.stringify([sid, at, at < 0 ? null : msgs[at].content ?? null])).digest("hex")',
    'const key = String(chat.__lcode_task_key ?? "") || createHash("sha256").update(JSON.stringify([sid, at, at < 0 ? null : msgs[at].content ?? null])).digest("hex")',
  );
  // 会话必须来自 Host 关联；同提示词不能合并两个 workspace/remote session。
  source = replacePinnedRegion(
    source,
    'function sessionOf(chat, named = "") {',
    "// SESSION carries",
    `function sessionOf(chat, named = "") {
  const key = String(named || chat.prompt_cache_key || "").trim()
  if (!key) return randomUUID()
  const h = createHash("sha256").update("lcode-qoder-session\\0" + key).digest("hex")
  return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20,32)
}

`,
  );
  // 10605 的首次 busy 事实交给 Runner，不在 worker 中等待后重复派发。
  source = replacePinned(
    source,
    "if (!f?.queue || waited >= QUEUE.recoveries || fallback)",
    "if (init.routingSingleAttempt || !f?.queue || waited >= QUEUE.recoveries || fallback)",
  );
  const renewed = "cred = asked.cred = next\n            continue";
  if (source.split(renewed).length !== 3)
    throw new Error("Pinned Qoder refresh branches no longer match");
  source = source.replaceAll(
    renewed,
    "cred = asked.cred = next\n            if (init.routingSingleAttempt) return errorResponse(f)\n            continue",
  );
  // 学习到上限供下次准入使用；本次许可不能借 reclamp 隐藏重发。
  if (source.split("if (!reclamped && reclamp(f, body, m))").length !== 3)
    throw new Error("Pinned Qoder reclamp branches no longer match");
  source = source.replaceAll(
    "if (!reclamped && reclamp(f, body, m)) {",
    "if (!reclamped && reclamp(f, body, m)) {\n          if (init.routingSingleAttempt) return errorResponse(f)",
  );
  return source;
}
