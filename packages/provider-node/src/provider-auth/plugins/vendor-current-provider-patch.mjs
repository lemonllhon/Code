import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchQoderMessages } from "./vendor-qoder-session-patch.mjs";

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
      'return { outcome: "claimed", message: said }',
      'return { outcome: "claimed", effects, message: said }',
    );
    // 忙碌属于原 Runner 的预算；保留上游结构化 busy 响应，不能在 hook 内重发。
    return replacePinned(
      source,
      "if (!cap || i >= BUSY_WAITS.length)",
      "if (!cap || o.routingSingleAttempt || i >= BUSY_WAITS.length)",
    );
  }
  if (path === "kiro/index.mjs") {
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
  if (path === "trae/index.mjs" || path === "commandcode/index.mjs") return source;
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
      "const rows = freeWindowRows(account, Date.now(), process.cwd(), process.env, homedir(), win)",
      "const rows = null",
    );
    source = replacePinned(
      source,
      'import { gzipSync } from "node:zlib"',
      'import { gzip } from "node:zlib"\nimport { promisify } from "node:util"\nconst gzipRequest = promisify(gzip)',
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
    return source;
  }
  if (path === "grok/index.mjs") {
    source = replacePinned(
      source,
      "await res.body?.cancel().catch(() => {})\n              await remember(auth, c)",
      "await remember(auth, c)\n              if (init?.routingSingleAttempt) return kept(res)\n              await res.body?.cancel().catch(() => {})",
    );
    return source;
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
  source = replacePinned(
    source,
    "cred = asked.cred = next\n          continue",
    "cred = asked.cred = next\n          if (init.routingSingleAttempt) return errorResponse(f)\n          continue",
  );
  return source;
}
