import { patchTraeEarlyRenewal } from "./vendor-trae-expiry-patch.mjs";
import { patchQoderOutput } from "./vendor-qoder-output-patch.mjs";
import { patchScopedProjectAccess } from "./vendor-zcode-project-access-patch.mjs";
import { patchWorkBuddyRuntime } from "./vendor-workbuddy-runtime-patch.mjs";
import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchQoderMessages } from "./vendor-qoder-session-patch.mjs";
import { patchKiroRuntime } from "./vendor-kiro-runtime-patch.mjs";

/** 2026-10-24 固定升级后的本地边界；上游协议修复由原始快照提供，禁止重复注入旧补丁。 */
export function patchCurrentProvider(path, source) {
  if (path === "zcode/index.mjs") {
    source = patchScopedProjectAccess(source);
    // 根因：签到/配置接口返回非 2xx HTML 或无 msg JSON 时原错误只剩 HTTP 状态文本，排查困难（plugins ccd44a8f3 / #2383）。
    // 修复依据：无 msg 时提取 JSON 备选错误字段或去标签折叠空白后的前 200 字符摘要。
    source = replacePinned(
      source,
      "async function call(method, url, { auth, body, headers, device, signal } = {}) {",
      `const SAID_MAX = 200
function replySays(env, text) {
  let said = ""
  if (env && typeof env === "object") {
    const e = env.error
    said = [env.message, env.error_msg, typeof e === "string" ? e : e?.message ?? e?.msg].find((v) => typeof v === "string" && v.trim()) ?? ""
  } else {
    const head = String(text ?? "").trim().slice(0, 16384)
    if (/^\\s*</.test(head)) said = head.replace(/<(script|style)[^>]*>[\\s\\S]*?<\\/\\1>/gi, " ").replace(/<[^>]*>/g, " ")
    else said = head
  }
  said = said.replace(/\\s+/g, " ").trim()
  return said.length > SAID_MAX ? said.slice(0, SAID_MAX).trimEnd() + "…" : said
}
async function call(method, url, { auth, body, headers, device, signal } = {}) {`,
    );
    source = replacePinned(
      source,
      '    const said = env?.msg ? (code && code !== "0" ? `${env.msg} (${res.status}, code ${code})` : `${env.msg} (${res.status})`) : (STATUS_TEXT[res.status] ?? `${res.status} ${res.statusText}`.trim())\n    const err = new ZError(said, res.status)',
      `    const fallback = env?.msg ? "" : replySays(env, text)
    const said = env?.msg ? (code && code !== "0" ? \`\${env.msg} (\${res.status}, code \${code})\` : \`\${env.msg} (\${res.status})\`) : (fallback ? \`\${fallback} (\${res.status})\` : "")
    const err = new ZError(said || (STATUS_TEXT[res.status] ?? \`\${res.status} \${res.statusText}\`.trim()), res.status)`,
    );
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
  if (path === "kiro/index.mjs") return patchKiroRuntime(source);
  if (path === "trae/index.mjs") {
    source = patchTraeEarlyRenewal(source);
    // 两个端点都没给条目时保留最近值；取得条目但全部禁用时必须清空。
    source = replacePinned(
      source,
      "if (models?.length) lastGood.set(who, models)",
      "if (models) lastGood.set(who, models)",
    );
    source = replacePinned(
      source,
      "if (!all.length) return { ...provider.models, [FELL_BACK]: true }",
      "if (!all.length) return failed ? { ...provider.models, [FELL_BACK]: true } : {}",
    );
    // 半截对象起始符可能只是下一项，只有完整首键、完整值或较长重复快照才可省略。
    source = replacePinned(
      source,
      "if (!next || prev.startsWith(next)) return // nothing new",
      String.raw`if (!next) return
    const firstKey = /^\s*\{\s*("(?:[^"\\]|\\.)*")\s*:/
    const key = firstKey.exec(next)?.[1]
    if (prev.startsWith(next) && (done(prev) || (key && key === firstKey.exec(prev)?.[1]) || (next === prev && next.length >= 8))) return`,
    );
    source = replacePinned(
      source,
      "if (next.startsWith(prev) || done(prev)) o.arguments = next",
      "if ((next !== prev && next.startsWith(prev)) || done(prev)) o.arguments = next",
    );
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
  if (path === "workbuddy/index.mjs") return patchWorkBuddyRuntime(source);
  if (path === "grok/index.mjs") {
    source = replacePinned(
      source,
      "await remember(auth, c)\n                res = await send(c.key)",
      "await remember(auth, c)\n                if (init?.routingSingleAttempt) return new Response(said, { status: res.status, headers: res.headers })\n                res = await send(c.key)",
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
      "return kept(await cutRetry(await sendWithRenewal(), sendWithRenewal))",
      "return kept(await cutRetry(await sendWithRenewal(), sendWithRenewal, { singleAttempt: init?.routingSingleAttempt === true }))",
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
  source = patchQoderOutput(patchQoderMessages(source));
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
