import { replacePinned } from "./vendor-source-patch.mjs";

/** 新 pin 已包含原生签名/轮换；仅保留有界读取、明确零奖励和 Host 身份反馈。 */
export function patchMiniMaxCheckin(source) {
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
    "env = obj(JSON.parse(await res.text()))",
    "env = obj(JSON.parse(await accountText(res)))",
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
    "if (!res.ok) throw Object.assign(new Error(`${what}: HTTP ${res.status}`), { status: res.status })",
    "if (!res.ok) { await res.body?.cancel().catch(() => {}); throw Object.assign(new Error(`${what}: HTTP ${res.status}`), { status: res.status }) }",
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
  return replacePinned(
    source,
    "return await checkinOf(site, a.access, undefined)",
    'return { ...(await checkinOf(site, a.access, undefined)), signIn: "renewed" }',
  );
}
