import { kiroEntraTokenUrl } from "./refresh-policy.mjs";
import { replacePinned } from "./vendor-source-patch.mjs";

export function patchRemainingProviders(path, source) {
  if (path === "kiro/index.mjs") {
    // IDE 回调文件不能为 Entra 刷新凭据指定任意目的地。
    source = replacePinned(
      source,
      "async function readIDE() {",
      `function kiroTokenEndpoint(value) {
  try {
    const url = new URL(value)
    if (!${kiroEntraTokenUrl}.test(url.href)) return ""
    return url.href
  } catch { return "" }
}
async function readIDE() {`,
    );
    source = replacePinned(
      source,
      "if (!c.tokenURL) throw gone",
      'if (!c.tokenURL && c.idePath) throw new Error("Renew this enterprise sign-in in Kiro IDE.")\n      if (!c.tokenURL) throw gone',
    );
    source = replacePinned(
      source,
      'fetch(url, { method: "POST", headers: { "Content-Type": contentType',
      'fetch(url, { method: "POST", redirect: "error", headers: { "Content-Type": contentType',
    );
    return replacePinned(
      source,
      'typeof t.tokenEndpoint === "string" ? t.tokenEndpoint : ""',
      "kiroTokenEndpoint(t.tokenEndpoint)",
    );
  }
  if (path === "factory/index.mjs") {
    // 目录来自 Droid 1.21.1，保留默认首选项及现有协议路由。
    source = replacePinned(
      source,
      "  // The Fast Mode models come last",
      `  ["gemini-4-hydrogen", "Gemini 4 Hydrogen", GEMINI, "google", 1000000, 65536, E4, true, 0.6],
  ["gpt-6.2-astra", "GPT-6.2 Astra", RESPONSES, "openai", 1050000, 128000, E5, true, 3.2],
  ["gpt-6.2-sol", "GPT-6.2 Sol", RESPONSES, "openai", 1050000, 128000, E5, true, 0.8],
  ["gpt-6.1-terra", "GPT-6.1 Terra", RESPONSES, "openai", 1050000, 128000, E6, true, 0.4],
  ["gemini-4-neon", "Gemini 4 Neon", GEMINI, "google", 1048576, 65536, E4, true, 1.2],
  ["muse-spark-open", "Muse Spark Open", CHAT, "baseten", 1040000, 131072, E5, true, 0.5],
  // The Fast Mode models come last`,
    );
    source = replacePinned(
      source,
      '  ["gpt-6-sol-fast",',
      `  ["gpt-6.2-astra-fast", "GPT-6.2 Astra Fast Mode", RESPONSES, "openai", 1050000, 128000, E5, true, 6.4],
  ["gpt-6.2-sol-fast", "GPT-6.2 Sol Fast Mode", RESPONSES, "openai", 1050000, 128000, E5, true, 1.6],
  ["gpt-6-sol-fast",`,
    );
    return replacePinned(
      source,
      "  delete m.stream\n",
      `  delete m.stream
  if (model === "gemini-4-neon" && m.generationConfig && typeof m.generationConfig === "object")
    for (const key of ["temperature","topP","topK","top_p","top_k"]) delete m.generationConfig[key]
`,
    );
  }
  if (path === "qoder/index.mjs") {
    // 相同 token 的续期也可能延长有效期；不产生空写入或错误的登录状态变更。
    source = replacePinned(
      source,
      "function changed(a, b) {",
      `async function saveQoderRenewal(a, next, save, renewals) {
  const fields = Object.keys(changed(a, next))
  if (!fields.length) return
  await save(next)
  if (fields.some(field => field !== "expires")) renewals.add(next)
}
function changed(a, b) {`,
    );
    source = replacePinned(
      source,
      "  const renewals = new WeakSet()",
      `  const renewals = new WeakSet()
  const persist = body => client.auth.set({path:{id:ID}, body})`,
    );
    for (const context of [
      "if (a.expires - Date.now() > REFRESH_LEAD) return a",
      "for (const v of spent.values()) if (v.got.access === refused && now - v.at < RELOGIN_GAP) return undefined",
    ]) {
      const prefix = context + "\n      const next = { ...a, ...(await renew(a)) }\n      ";
      source = replacePinned(
        source,
        prefix +
          "await client.auth.set({ path: { id: ID }, body: next })\n      renewals.add(next)",
        prefix + "await saveQoderRenewal(stored, next, persist, renewals)",
      );
    }
    source = replacePinned(
      source,
      "            if (next && next.access !== cred.access) {",
      "            if (next && next.access === cred.access) stillFree.add(cred.access)\n            else if (next) {",
    );
    // fetch 中止后已返回的 reader 仍可能挂起；按本次请求信号取消，并释放读锁。
    source = replacePinned(
      source,
      "async function opened(res, tools) {\n  const it = events(res.body, tools)",
      `async function opened(res, tools, signal) {
  if (!signal) {
    const it = events(res.body, tools)
    return { it, first: await it.next() }
  }
  const reader = res.body.getReader()
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}) }
  async function* chunks() {
    signal.addEventListener("abort", cancel, { once: true })
    try {
      if (signal.aborted) cancel()
      for (;;) {
        const chunk = await reader.read()
        signal.throwIfAborted()
        if (chunk.done) return
        yield chunk.value
      }
    } finally {
      signal.removeEventListener("abort", cancel)
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  const it = events(chunks(), tools)`,
    );
    return replacePinned(
      source,
      'await opened(res, chat.tool_choice !== "none" ? (chat.tools ?? []).filter((t) => t?.type === "function") : [])',
      'await opened(res, chat.tool_choice !== "none" ? (chat.tools ?? []).filter((t) => t?.type === "function") : [], callSignal)',
    );
  }
  if (path === "trae/index.mjs") {
    // 企业登录可只返回域名；仍需在原 HTTPS 和域名校验后使用。
    source = replacePinned(
      source,
      'const u = new URL(String(h ?? "").trim())',
      `const named = String(h ?? "").trim()
    const u = new URL(/^[a-z0-9.-]+(?:\\/|$)/i.test(named) ? "https://" + named : named)`,
    );
    source = replacePinned(
      source,
      "function fromAuth(auth, site) {",
      `function seatHost(auth, site) {
  if (auth.api || auth.host) return ""
  try {
    const payload = JSON.parse(Buffer.from(auth.access.split(".")[1], "base64url").toString())
    const scope = typeof payload.scope === "string" ? payload.scope : payload.data?.scope
    return String(scope).toLowerCase() === "saas" ? traeHost(site.consoleHost) : ""
  } catch { return "" }
}
function fromAuth(auth, site) {`,
    );
    source = replacePinned(
      source,
      'if (auth?.type !== "oauth" || !auth.access) return null',
      'if (auth?.type !== "oauth" || !auth.access) return null\n  const enterpriseHost = seatHost(auth, site)',
    );
    source = replacePinned(source, 'api: auth.api || "",', "api: auth.api || enterpriseHost,");
    source = replacePinned(source, 'host: auth.host || "",', "host: auth.host || enterpriseHost,");
    return replacePinned(
      source,
      'const host = q.get("host") || info.Host || (enterprise ? q.get("consoleHost") || "" : "")',
      'const host = [q.get("host"), info.Host, ...(enterprise ? [q.get("consoleHost"), site.consoleHost] : [])].map(traeHost).find(Boolean) || ""',
    );
  }
  if (path === "zcode/index.mjs") {
    // 正常结果也可能带 code:0；只诊断精确的空响应封装。
    return replacePinned(
      source,
      "  const status = spentUp(text, res.status) ? 429 : res.status",
      `  if (res.status === 200 && text.length <= 1024) {
    let envelope
    try { envelope = JSON.parse(text) } catch {}
    if (envelope && [0, "0"].includes(envelope.code) && envelope.msg === "" &&
        Object.keys(envelope).every(key => key === "code" || key === "msg")) {
      return Response.json({ error: { type: "invalid_request_error", message: "ZCode returned an empty reply. Check client version compatibility." } }, {status:400})
    }
  }
  const status = spentUp(text, res.status) ? 429 : res.status`,
    );
  }
  return source;
}
