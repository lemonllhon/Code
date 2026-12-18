import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

/** 新 pin 已包含原生签名/轮换；仅保留有界读取、明确零奖励和 Host 身份反馈。 */
export function patchMiniMaxCheckin(source) {
  // 厂商错误常同时给状态码及含用户数据的说明；签到只传阶段及数字码，不用正文推测原因。
  source = replacePinned(
    source,
    'throw new Error(`${what}: ${str(si, "message") ?? str(si, "msg") ?? "status " + si.code}`)',
    'throw new Error(`${what}: ${what.startsWith("check-in ") ? "status " + si.code : str(si, "message") ?? str(si, "msg") ?? "status " + si.code}`)',
  );
  source = replacePinned(
    source,
    'throw new Error(`${what}: ${str(br, "status_msg") ?? "status " + br.status_code}`)',
    'throw new Error(`${what}: ${what.startsWith("check-in ") ? "status " + br.status_code : str(br, "status_msg") ?? "status " + br.status_code}`)',
  );
  // 付费积分可能与签到赠额混在同一积分池；只展示可证实的剩余赠额，路由继续服从套餐上限。
  source = replacePinned(
    source,
    "let total = 0, left = 0, soonest, free = false",
    "let total = 0, left = 0, soonest, free = false, giftRemaining = 0",
  );
  source = replacePinned(
    source,
    "if (b.credit_type === 2 && Math.min(rest, granted) > 0) free = true",
    "if (b.credit_type === 2 && Math.min(rest, granted) > 0) { free = true; giftRemaining += Math.min(rest, granted) }",
  );
  source = replacePinned(
    source,
    "...(free ? { free: true } : {})",
    "...(free ? { free: true, giftRemaining } : {})",
  );
  source = replacePinned(
    source,
    "if (cw) windows = onCredits(windows, cw, m.hasTokenPlan)",
    `if (cw) {
                windows = [...windows, { ...cw, ...(m.hasTokenPlan ? { kind: "informational" } : {}) }]
                if (cw.giftRemaining > 0) windows.push({ id: "minimax-checkin-credits", name: "Check-in credits", remaining: cw.giftRemaining, unit: "credits", kind: "informational" })
              }`,
  );
  // 未收到 HTTP 不证明领取未执行，不能把副作用重放到备用域名。
  source = replacePinned(
    source,
    "const alt = origin === site.agent ? site.agentFallback : undefined",
    'const alt = path !== "/minimax-cloud/api/v1/signin/claim" && origin === site.agent ? site.agentFallback : undefined',
  );
  source = replacePinned(
    source,
    'out.push({ name: own, display: "Unlimited", aside: true })',
    'out.push({ name: own, display: "Unlimited", unlimited: true, aside: true })',
  );
  // 固定上游完整依赖闭包，但 auth Worker 不注册云工具、不读另一个应用的账号库。
  for (const line of [
    'import { readFile } from "node:fs/promises"',
    'import { join } from "node:path"',
    'import { compactToolsOn, createConnectorTools } from "./connector-tools.mjs"',
    'import { createWebTools } from "./web-tools.mjs"',
    'import { mediaConfigModels, withMediaModels, createSearchHook, handleMediaFetch } from "./native.mjs"',
    "    ...mediaConfigModels(),",
    "      search: createSearchHook(site, (access, path, body, opts) => postTool(site, access, path, body, opts)),",
  ])
    source = replacePinned(source, line, "");
  source = replacePinned(
    source,
    "return withMediaModels(Object.fromEntries(ms.map((m) => [m.id, modelOf(site, provider, m, host)])), site, provider)",
    "return Object.fromEntries(ms.map((m) => [m.id, modelOf(site, provider, m, host)]))",
  );
  source = replacePinnedRegion(
    source,
    "              // A 401 is renewed per tool call inside the transport,",
    "              let res",
    "",
  );
  source = replacePinnedRegion(
    source,
    "                res = await handleMediaFetch(url, {",
    "                res = await send(a)",
    "",
  );
  source = replacePinned(
    source,
    "                  did = true\n                  res = await send(a)",
    "                  did = true\n                  if (init?.routingSingleAttempt) return answer(site, res, did, requestModel(body))\n                  await res.body?.cancel().catch(() => {})\n                  res = await send(a)",
  );
  source = replacePinnedRegion(
    source,
    "// Tools run outside a chat account's scope.",
    "export const MiniMaxCodeAuthPlugin",
    "",
  );
  source = replacePinned(
    source,
    "SITES, MODELS, createToolRequest, postTool, makeTokenRequest, parseToolEnvelope, toolHttpError, signed",
    "SITES, MODELS, signed",
  );
  source = replacePinned(
    source,
    "// ---- requests",
    String.raw`// 账号接口也必须有界消费，错误/超限立即关闭原流，不再领取。
async function accountText(res) {
  if (!res.body) return ""
  const reader = res.body.getReader(), decoder = new TextDecoder()
  let bytes = 0, text = ""
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return text + decoder.decode()
      bytes += part.value.byteLength
      if (bytes > 1024 * 1024) throw new Error("MiniMax account response too large")
      text += decoder.decode(part.value, { stream: true })
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

` + "// ---- requests",
  );
  source = replacePinned(
    source,
    "return { text: await res.text() }",
    "return { text: await accountText(res) }",
  );
  source = replacePinned(
    source,
    "if (res.status === 401 || res.status === 403) throw new AccountRefused(",
    "if (res.status === 401 || res.status === 403) { await res.body?.cancel().catch(() => {}); throw new AccountRefused(",
  );
  source = replacePinned(
    source,
    "throw new AccountRefused(`${what}: the sign-in was refused (HTTP ${res.status})`, res.status)",
    "throw new AccountRefused(`${what}: the sign-in was refused (HTTP ${res.status})`, res.status) }",
  );
  source = replacePinned(
    source,
    'const credit = pos(claim?.data, "points")',
    'const credit = typeof claim?.data?.points === "number" && Number.isFinite(claim.data.points) && claim.data.points >= 0 ? claim.data.points : undefined',
  );
  source = replacePinned(
    source,
    "...(credit ? { credit } : {})",
    "...(credit !== undefined ? { credit } : {})",
  );
  source = replacePinned(
    source,
    'const points = pos(today, "points")',
    'const points = typeof today.points === "number" && Number.isFinite(today.points) && today.points >= 0 ? today.points : undefined',
  );
  source = replacePinned(
    source,
    "...(points ? { credit: points } : {})",
    "...(points !== undefined ? { credit: points } : {})",
  );
  // 原因：MiniMax 1008 归一化为 403 模型级拒绝时，routingSingleAttempt 若无语义头会将其覆盖回上游 429/402。
  // 修复依据：写入内部语义头由 single-attempt.ts 剥离并放行 403，隔离单模型付费门槛与整账号冷却。
  source = replacePinned(
    source,
    `  if (model && MODEL_UNPAID.test(text)) {
    headers.set("content-type", "application/json")
    return new Response(JSON.stringify(modelUnpaid(site, model)), { status: 403, statusText: "Forbidden", headers })
  }`,
    `  if (model && MODEL_UNPAID.test(text)) {
    headers.set("content-type", "application/json")
    headers.set("x-lcode-minimax-model-refusal", "true")
    return new Response(JSON.stringify(modelUnpaid(site, model)), { status: 403, statusText: "Forbidden", headers })
  }`,
  );
  return replacePinned(
    source,
    "return await checkinOf(site, a.access, undefined)",
    'return { ...(await checkinOf(site, a.access, undefined)), signIn: "renewed" }',
  );
}
