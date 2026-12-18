import { replacePinned } from "./vendor-source-patch.mjs";

/**
 * R10: Trae 0.2.66 行为级适配（保留 0.2.66 pin，严格排除 IDE 3.4.x 客户端伪装与隐藏 POST 重试）：
 * 1) 无重试流头/流静默超时护栏（sse 内 readWithin，防僵死连接无限挂起，重试权严格归属 LCode Runner）；
 * 2) 商业版 3s 账单结算等待 + settled 判据 + cached_tokens 上限钳制 + SSE keepalive 细粒度保活（plugins 268f9fc3 / 8ced61bd）；
 * 3) Trae CN 4011 持续拒绝分类与 Retry-After: 1800（plugins 08eb6426）。
 */
export function patchTraeP1(source) {
  // 1) 无重试流头/流静默超时（不引入任何隐藏 POST 重试循环）。
  source = replacePinned(
    source,
    "async function* sse(stream) {",
    `const streamHead = () => {
  const n = Number.parseInt(process.env.LCODE_TRAE_STREAM_HEAD_MS ?? process.env.MAGPIE_TRAE_STREAM_HEAD_MS ?? "", 10)
  return Number.isFinite(n) && n >= 0 ? n : 300_000
}
const streamIdle = () => {
  const n = Number.parseInt(process.env.LCODE_TRAE_STREAM_IDLE_MS ?? process.env.MAGPIE_TRAE_STREAM_IDLE_MS ?? "", 10)
  return Number.isFinite(n) && n >= 0 ? n : 120_000
}
class Quiet extends Error {
  constructor(phase, ms) {
    super(\`\${phase === "head" ? "no answer started" : "the answer stopped"}: nothing from Trae for \${Math.round(ms / 1000)}s\`)
    this.name = "Quiet"
    this.phase = phase
    this.ms = ms
  }
}
function readWithin(reader, ms, phase) {
  if (!ms) return reader.read()
  let timer
  const over = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Quiet(phase, ms)), ms)
    timer.unref?.()
  })
  return Promise.race([reader.read(), over]).finally(() => clearTimeout(timer))
}
async function* sse(stream) {`,
  );
  source = replacePinned(
    source,
    `  const reader = stream.getReader()
  const dec = new TextDecoder()
  let buf = ""`,
    `  const reader = stream.getReader()
  const dec = new TextDecoder()
  const head = streamHead()
  const idle = streamIdle()
  let started = false
  let buf = ""`,
  );
  source = replacePinned(
    source,
    `      const { value, done } = await reader.read()
      if (done) break`,
    `      const { value, done } = await readWithin(reader, started ? idle : head, started ? "idle" : "head")
      if (done) break
      started = true`,
  );

  // 2) 商业版 3s 结算等待、超时退避、settled 判据、cached_tokens 钳制与 SSE keepalive 保活。
  source = replacePinned(
    source,
    `const BILLING_WAIT = { stream: 400, body: 2500 }
const BILLING_SETTLE = [150, 300, 600]`,
    `const BILLING_WAIT = { stream: 3000, body: 3000 }
const BILLING_SETTLE = [150, 300, 600]
const BILLING_LAST = 500`,
  );
  source = replacePinned(
    source,
    `function signalWithTimeout(signal, ms) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  const onAbort = () => ctl.abort()
  if (signal) {
    if (signal.aborted) ctl.abort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }
  return {
    signal: ctl.signal,
    done() {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
    },
  }
}`,
    `function signalWithTimeout(signal, ms) {
  const ctl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctl.abort()
  }, ms)
  const onAbort = () => ctl.abort()
  if (signal) {
    if (signal.aborted) ctl.abort()
    else signal.addEventListener("abort", onAbort, { once: true })
  }
  return {
    signal: ctl.signal,
    get timedOut() {
      return timedOut
    },
    done() {
      clearTimeout(timer)
      signal?.removeEventListener?.("abort", onAbort)
    },
  }
}`,
  );
  source = replacePinned(
    source,
    `  } catch {
    return null
  } finally {
    t.done()
  }`,
    `  } catch {
    return t.timedOut || signal?.aborted ? false : null
  } finally {
    t.done()
  }`,
  );
  source = replacePinned(
    source,
    `  const before = readings.get(key) ?? null
  const saw = before ? total(before) : null
  const deadline = Date.now() + wait
  let record = null
  for (let attempt = 0; ; attempt++) {
    record = await recordOf(a, site, session, signal, deadline - Date.now())
    if (record === false) return null // a record Trae refused: asking again will not settle it
    if (record && (saw === null || total(record) > saw)) break // this turn's charge is in it
    if (record && total(record) < saw) {
      // its books went back: another record (a new period, a reset), not
      // this turn's share. It becomes the baseline, and this turn reports
      // nothing of Trae's.
      remember(key, record)
      return null
    }
    const pause = BILLING_SETTLE[attempt]
    if (!pause || Date.now() + pause >= deadline) break
    await new Promise((r) => setTimeout(r, pause))
  }
  if (traeDebug()) console.error(\`trae debug: billing \${String(session).slice(0, 8)} \${record ? \`in=\${record.input} out=\${record.output} cache=\${record.cacheRead} credits=\${record.credits}\` : "no settled record"}\${before ? " (a baseline is held)" : ""}\`)
  if (!record || (saw !== null && total(record) <= saw)) return null // never moved: keep the old baseline
  remember(key, record)
  if (!before) {
    // no baseline for this conversation: a record that holds only this turn's
    // own prompt and reply is this turn's charge - a conversation this plugin
    // has not read before, or one whose session names the turn (a caller that
    // names no conversation) - and is reported as it is. One that holds more
    // is the conversation's, and is only the baseline of the turns after it.
    return ownCharge(record, usage) ? { credits: record.credits, cacheRead: record.cacheRead } : null
  }
  const share = (now, then) => Math.max(0, (now ?? 0) - (then ?? 0))
  return { credits: share(record.credits, before.credits), cacheRead: share(record.cacheRead, before.cacheRead) }`,
    `  const before = readings.get(key) ?? null
  const saw = before ? total(before) : null
  const moved = (r) => Boolean(r && (saw === null || total(r) > saw))
  const settled = (r) =>
    before
      ? (r.cacheRead ?? 0) > (before.cacheRead ?? 0) || (r.credits ?? 0) > (before.credits ?? 0)
      : (r.cacheRead ?? 0) > 0 || (r.credits ?? 0) > 0
  const deadline = Date.now() + wait
  let record = null
  for (let attempt = 0; ; attempt++) {
    record = await recordOf(a, site, session, signal, deadline - Date.now())
    if (record === false) return null
    if (record && saw !== null && total(record) < saw) {
      remember(key, record)
      return null
    }
    if (moved(record) && settled(record)) break
    const left = deadline - Date.now() - BILLING_LAST
    if (left <= 0 || signal?.aborted) break
    await new Promise((r) => setTimeout(r, Math.min(left, BILLING_SETTLE[Math.min(attempt, BILLING_SETTLE.length - 1)])))
  }
  const whole = moved(record) && settled(record)
  if (traeDebug()) console.error(\`trae debug: billing \${String(session).slice(0, 8)} \${record ? \`in=\${record.input} out=\${record.output} cache=\${record.cacheRead} credits=\${record.credits}\${whole ? "" : " (not settled)"}\` : "no settled record"}\${before ? " (a baseline is held)" : ""}\`)
  if (!whole) {
    if (saw === null && moved(record)) remember(key, record)
    return null
  }
  remember(key, record)
  const asked = Number(usage?.prompt_tokens) || 0
  const clampCache = (n) => (n == null ? null : asked > 0 ? Math.min(n, asked) : n)
  if (!before) {
    return ownCharge(record, usage) ? { credits: record.credits, cacheRead: clampCache(record.cacheRead) } : null
  }
  const share = (now, then) => Math.max(0, (now ?? 0) - (then ?? 0))
  const cacheRead = record.cacheRead == null ? null : clampCache(share(record.cacheRead, before.cacheRead))
  return { credits: share(record.credits, before.credits), cacheRead }`,
  );
  source = replacePinned(
    source,
    `      keep = cut > 0 ? setInterval(() => {
        if (!gone && Date.now() - quietFrom >= tune.keepEvery) put(enc.encode(": keepalive\\n\\n"))
      }, tune.keepEvery) : null`,
    `      keep = cut > 0 || billing ? setInterval(() => {
        if (!gone && Date.now() - quietFrom >= tune.keepEvery) put(enc.encode(": keepalive\\n\\n"))
      }, Math.max(10, Math.floor(tune.keepEvery / 4))) : null`,
  );

  // 3) Trae CN 4011 持续拒绝分类与 Retry-After: 1800（非 quota 措辞，避免误判为额度耗尽）。
  source = replacePinned(
    source,
    `const errorResponse = (status, message, signIn) => {
  const headers = { "content-type": "application/json" }
  if (signIn) headers["X-Magpie-Sign-In"] = signIn
  return new Response(JSON.stringify({ error: { message, type: status === 429 ? "rate_limit_error" : "api_error", code: null } }), { status, headers })
}`,
    `const TRAE_CN_4011_LONG_MS = 30 * 60_000
const traeCn4011Runs = new Map()
const traeCnLastAnswered = new Map()
function recordTraeCnAnswered(accountKey) {
  if (!accountKey) return
  traeCn4011Runs.delete(accountKey)
  traeCnLastAnswered.set(accountKey, Date.now())
}
function classifyTraeCn4011(site, message, accountKey) {
  const now = Date.now()
  const baseMsg = \`\${site.realm}: \${message} (code 4011)\`
  if (!accountKey) return errorResponse(429, baseMsg)
  const firstAt = traeCn4011Runs.get(accountKey) ?? now
  if (!traeCn4011Runs.has(accountKey)) traeCn4011Runs.set(accountKey, firstAt)
  const lastOk = traeCnLastAnswered.get(accountKey) ?? 0
  const sustained = now - firstAt >= TRAE_CN_4011_LONG_MS || (lastOk > 0 && now - lastOk >= TRAE_CN_4011_LONG_MS)
  if (!sustained) return errorResponse(429, baseMsg)
  return errorResponse(
    429,
    \`\${baseMsg}. Sustained 4011 rejection detected (not a short burst); Trae CN may be refusing external client requests on this account — retry later or switch account.\`,
    undefined,
    1800,
  )
}
const errorResponse = (status, message, signIn, retryAfterSeconds) => {
  const headers = { "content-type": "application/json" }
  if (signIn) headers["X-Magpie-Sign-In"] = signIn
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) headers["retry-after"] = String(Math.ceil(retryAfterSeconds))
  return new Response(JSON.stringify({ error: { message, type: status === 429 ? "rate_limit_error" : "api_error", code: null } }), { status, headers })
}`,
  );
  source = replacePinned(
    source,
    `function failure(site, status, code, message, ctx = "") {
  message = message || statusLine(status)
  if (status === 401 || lapsedCode(code, site) || (status === 403 && lapsedWords.test(message))) {
    return errorResponse(401, \`\${site.realm}'s sign-in has expired (\${message}); sign in again\`, "expired")
  }
  if (status === 429 || quotaCode(code) || (status === 403 && quotaWords.test(message))) return errorResponse(429, \`\${site.realm}: \${message}\`)`,
    `function failure(site, status, code, message, ctx = "", accountKey = "") {
  message = message || statusLine(status)
  if (status === 401 || lapsedCode(code, site) || (status === 403 && lapsedWords.test(message))) {
    return errorResponse(401, \`\${site.realm}'s sign-in has expired (\${message}); sign in again\`, "expired")
  }
  if (site.id === "trae-cn" && String(code ?? "") === "4011") {
    return classifyTraeCn4011(site, message, accountKey)
  }
  if (status === 429 || quotaCode(code) || (status === 403 && quotaWords.test(message))) return errorResponse(429, \`\${site.realm}: \${message}\`)`,
  );
  source = replacePinned(
    source,
    "                  last = failure(site, why.status, why.code, why.message)\n                  if (onConsole(host) && consoleRefuses(e.code)) { refused = true; break }\n                  if (res.status === 400 && wrongFunction(e.code)) continue",
    '                  last = failure(site, why.status, why.code, why.message, "", a.uid || a.accountId || "")\n                  if (onConsole(host) && consoleRefuses(e.code)) { refused = true; break }\n                  if (res.status === 400 && wrongFunction(e.code)) continue',
  );
  source = replacePinned(
    source,
    "                  last = failure(site, why.status, why.code, why.message)\n                  if (onConsole(host) && consoleRefuses(e.code)) { refused = true; break }\n                  if (wrongFunction(e.code)) continue",
    '                  last = failure(site, why.status, why.code, why.message, "", a.uid || a.accountId || "")\n                  if (onConsole(host) && consoleRefuses(e.code)) { refused = true; break }\n                  if (wrongFunction(e.code)) continue',
  );
  source = replacePinned(
    source,
    "                  last = failure(site, why.status, why.code, why.message)\n                  if (onConsole(host) && consoleRefuses(err.code)) {",
    '                  last = failure(site, why.status, why.code, why.message, "", a.uid || a.accountId || "")\n                  if (onConsole(host) && consoleRefuses(err.code)) {',
  );
  source = replacePinned(
    source,
    "                fnOf.set(who, fn)",
    '                recordTraeCnAnswered(a.uid || a.accountId || "")\n                fnOf.set(who, fn)',
  );
  return replacePinned(
    source,
    "export const _internal = { settleMs: SETTLE_MS,",
    "export const _internal = { settleMs: SETTLE_MS, BILLING_WAIT, streamHead, streamIdle, Quiet, readWithin, classifyTraeCn4011, recordTraeCnAnswered,",
  );
}
