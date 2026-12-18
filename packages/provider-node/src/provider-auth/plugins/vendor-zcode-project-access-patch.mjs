import { replacePinned } from "./vendor-source-patch.mjs";

// BigModel/Z.AI 的项目令牌是同一已授权项目的短期凭据（plugins 2414f1b8）。
// 长期保存位置，模型与额度请求复用原 located 所有者，轮换后只使用本代次的缓存。
export function patchScopedProjectAccess(source) {
  // 原因：BigModel 下线 /api_keys/copy/<id> 时可能返回 HTTP 200 + { code: 404, msg: "接口不存在: ..." }，
  // 需要保留封包 code（envCode）以便在 copy 路径切短期 PAT、在 PAT 路径精确识别已删除 key（plugins 4bbd52b36）。
  source = replacePinned(
    source,
    'if (code && code !== "0" && code !== "200") throw new ZError(env.msg || `error ${code}`, res.status)',
    'if (code && code !== "0" && code !== "200") { const err = new ZError(env.msg || `error ${code}`, res.status); err.envCode = Number(code) || 0; throw err }',
  );
  source = replacePinned(
    source,
    "async function projectKey(site, keys, auth, headers, want) {",
    `// 通用项目撤权必须原样返回；仅在明确禁止导出长期密钥或 /copy/ 路由 404 下线时切换短期项目授权。
function secretCopyDenied(error) {
  if (error?.status === 404 || error?.envCode === 404) return true
  return error?.status === 403 && /^(?:copy denied|secret export (?:is )?(?:disabled|forbidden)|禁止复制密钥|请求地址不允许访问)(?: [(].*)?$/i.test(error.message)
}
class ProjectSecretUnavailable extends Error {
  constructor(id) { super("Project secret unavailable"); this.id = id }
}
async function projectKey(site, keys, auth, headers, want) {`,
  );
  source = replacePinned(
    source,
    "headers, body: want",
    "headers, body: { ...want, usageScene: 1 }",
  );
  source = replacePinned(
    source,
    "secretKey)\n    } catch (e) {\n      throw new Error",
    "secretKey)\n    } catch (e) {\n      if (secretCopyDenied(e)) throw new ProjectSecretUnavailable(id)\n      throw new Error",
  );
  source = replacePinned(
    source,
    'const key = await projectKey(site, keysURL(root, org, proj), auth, undefined, { name: "zcode-api-key" })\n  const s = { key, base: SITES[site].base }',
    `const s = { key: "", base: SITES[site].base, site }
  try {
    s.key = await projectKey(site, keysURL(root, org, proj), auth, undefined, { name: "zcode-api-key" })
  } catch (error) {
    if (!(error instanceof ProjectSecretUnavailable)) throw error
    Object.assign(s, {token: auth, loc: {origin: root, org, project: proj, apiKeyId: error.id, pat: true}})
  }`,
  );
  source = replacePinned(
    source,
    "return { s, plan: await plan(s) }",
    "return { s, plan: await plan(await located({...s})) }",
  );
  source = replacePinned(
    source,
    "      return { err: `the team's GLM Coding Plan: ${e.message}`",
    `      if (e instanceof ProjectSecretUnavailable) {
        const state = {site, key: "", base, token: auth, org:p.org, project:p.project, loc:{origin:root, org:p.org, project:p.project, apiKeyId:e.id, pat:true}}
        await located({...state})
        return {s:state, plan:first(d.productName, "GLM Coding Team")}
      }
      return { err: \`the team's GLM Coding Plan: \${e.message}\``,
  );
  source = replacePinned(
    source,
    "    const err = new Error(`ZCode's team plan:",
    `    if (e instanceof ProjectSecretUnavailable) {
      Object.assign(s, {site, loc:{origin:SITES[site].api, org:s.org, project:s.project, apiKeyId:e.id, pat:true}})
      return (await located(s)).key
    }
    const err = new Error(\`ZCode's team plan:`,
  );
  // 从旧的 team 记录首次解析 PAT 后，仅把 loc 存回原凭据，不把短期 token 当长期 key。
  const save = "const next = { ...auth, refresh: JSON.stringify({ ...s, key }), access: key }";
  if (source.split(save).length !== 3) throw new Error("Unexpected ZCode team grant persistence");
  source = source.replaceAll(
    save,
    'const savedKey = s.loc?.pat ? "" : key\n                const next = { ...auth, refresh: JSON.stringify({ ...s, key: savedKey }), access: savedKey || s.jwt || "" }',
  );
  source = replacePinned(
    source,
    "body === undefined ? undefined : JSON.stringify(body), signal })",
    'body === undefined ? undefined : JSON.stringify(body), signal, ...(url.endsWith("/access_tokens") ? {redirect:"error"} : {}) })',
  );
  source = replacePinned(
    source,
    "const KEY_READ_MS = 20_000",
    `async function readProjectAccess(s, signal) {
  const l = s.loc, now = Date.now()
  const auth = "Bearer " + s.token.replace(/^Bearer\\s+/i, "")
  const token = await call("POST", keysURL(l.origin, l.org, l.project) + "/" + encodeURIComponent(l.apiKeyId) + "/access_tokens", {auth, body:{clientType:"lcode"}, headers:{"User-Agent":"LCode"}, signal})
  const limits = []
  if (token?.expiresAt != null) limits.push(Number(token.expiresAt) * 1000)
  if (token?.expiresIn != null) limits.push(now + Number(token.expiresIn) * 1000)
  const exp = Math.min(...limits)
  if (token?.enable === false || !first(token?.accessToken) || !Number.isFinite(exp) || exp <= Date.now()) throw new Error("No active project access token")
  return {key:token.accessToken, exp, renew:exp - Math.min(120000, (exp-now)/2)}
}
const KEY_READ_MS = 20_000`,
  );
  source = replacePinned(
    source,
    "async function located(s) {",
    "async function located(s, signal) {\n  signal?.throwIfAborted()",
  );
  source = replacePinned(
    source,
    "s = await located(stateOf(auth))\n            } catch",
    "s = await located(stateOf(auth), init?.signal ?? input?.signal)\n            } catch",
  );
  // 读取 secret 和交换 PAT 都要在转发授权之前验证厂商与路径。
  source = replacePinned(
    source,
    "  const l = s.loc\n  const at =",
    `  const l = s.loc
  const origins = s.site === "bigmodel" ? ["https://bigmodel.cn", "https://open.bigmodel.cn"] : s.site === "zai" ? ["https://api.z.ai", "https://z.ai"] : []
  if (!origins.includes(l.origin) || ![l.org, l.project, l.apiKeyId].every(id => typeof id === "string" && id && id !== "." && id !== "..")) throw new Error("Invalid project access location")
  const at =`,
  );
  source = replacePinned(
    source,
    "if (!got || (got.err && Date.now() - got.at >= 60_000)) {",
    "if (!got || (got.err && Date.now() - got.at >= 60_000) || (got.renew && Date.now() >= got.renew)) {",
  );
  source = replacePinned(
    source,
    '    try {\n      const secret = first((await call("GET", `${keysURL(l.origin',
    '    const previous = got\n    const timeout = AbortSignal.timeout(KEY_READ_MS)\n    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout\n    try {\n      if (l.pat || got?.exp) got = await readProjectAccess(s, requestSignal)\n      else {\n      const secret = first((await call("GET", `${keysURL(l.origin',
  );
  source = replacePinned(
    source,
    '    } catch (e) {\n      got = e?.status === 404 ? { key: "" } : { err: e }',
    `      }
    } catch (e) {
      signal?.throwIfAborted()
      if (e?.name === "AbortError") throw e
      if (secretCopyDenied(e) && !l.pat && !previous?.exp) {
        try { got = await readProjectAccess(s, requestSignal) }
        catch (error) { signal?.throwIfAborted(); if (error?.name === "AbortError") throw error; got = {err:error} }
      } else if (unreached(e) && previous?.exp > Date.now()) {
        got = {...previous, renew:Math.min(previous.exp, Date.now()+5000)}
      } else got = (e?.status === 404 || e?.envCode === 404) ? { key: "" } : { err: e }`,
  );
  source = replacePinned(
    source,
    "else if (!got.err) lastKeys.set(at, got.key)",
    "else if (!got.err && !got.exp) lastKeys.set(id, got.key)",
  );
  source = replacePinned(
    source,
    "auth, signal: AbortSignal.timeout(KEY_READ_MS)",
    "auth, signal: requestSignal",
  );
  source = replacePinned(
    source,
    "    if (got.err && unreached(got.err)",
    "    signal?.throwIfAborted()\n    if (got.err && unreached(got.err)",
  );
  // 额度读数只有带明确数值的 Coding Plan token 限额可解除相同 key 的 1113；赠额与 MCP 独立。
  source = replacePinned(
    source,
    "    const w = { name: windowName(span), used: 0 }",
    `    const w = { name: windowName(span), used: 0 }
    if (String(x?.type).toUpperCase() === "TOKENS_LIMIT") {
      w.id = "zcode-coding-limit-" + String(x.unit) + "-" + String(x.number)
      if (!isNum(x.percentage) && !(isNum(x.usage) && x.usage > 0 && (isNum(x.remaining) || isNum(x.currentValue)))) delete w.used
    }`,
  );
  // 仅 key-only 套餐的已确认 1113 交给 Host 的单 key 恢复策略，礼赠和团队路径独立。
  source = replacePinned(
    source,
    "if (why) return done(kept(why))",
    `if (why && !isTeam(s)) {
                const headers = new Headers(why.headers)
                headers.set("x-lcode-zcode-plan-refusal", "1113")
                headers.set("x-lcode-rate-limit-scope", "key")
                if (!headers.has("retry-after") && !headers.has("retry-after-ms")) headers.set("retry-after", "600")
                return done(kept(new Response(why.body, {status:429, headers})))
              }
              if (why) return done(kept(why))`,
  );
  return replacePinned(
    source,
    "lastKeys.get(at)) got.key = lastKeys.get(at)",
    "lastKeys.get(id)) got.key = lastKeys.get(id)",
  );
}
