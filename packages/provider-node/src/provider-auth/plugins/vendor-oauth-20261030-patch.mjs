import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";
import { patchDevinCallIds, patchDevinFrames } from "./vendor-devin-empty-patch.mjs";

/** 新 pin 已含图片/schema/prompt 修复；这里只保留 LCode 的提交、取消及单次推理边界。 */
export function patchOctoberProvider(path, source) {
  if (path === "factory/index.mjs") return source;
  // 0.1.14 已移除默认 pin 与 unpin 重发，删除被上游替代的旧补丁。
  if (path === "cline/index.mjs") return source;
  if (path === "cursor/index.mjs") {
    // 只有当前账号的最新额度同时证明另一模型池可用时，才缩小这次拒绝的作用域。
    source = replacePinned(
      source,
      "return { ...e, message: `${e.message.replace",
      'return { ...e, rateLimitScope: "model", message: `${e.message.replace',
    );
    source = replacePinned(
      source,
      'if (!limit && (code === "resource_exhausted" || status === 429) && /^model unavailable on free(?:\\s*:|\\.?$)/.test(low))\n    return out(403, msg + " — this model is not enabled on the Free plan with these settings")',
      'if (!limit && (code === "resource_exhausted" || status === 429) && /^model unavailable on free(?:\\s*:|\\.?$)/.test(low))\n    return { ...out(403, msg + " — this model is not enabled on the Free plan with these settings"), freePlanModelRefusal: true }',
    );
    source = replacePinned(
      source,
      "const errorResponse = ({ status, message })",
      "const errorResponse = ({ status, message, rateLimitScope, freePlanModelRefusal })",
    );
    source = replacePinned(
      source,
      'headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept" }',
      'headers: { "Content-Type": "application/json", "X-Magpie-Sign-In": "kept", ...(rateLimitScope === "model" ? { "x-lcode-rate-limit-scope": "model" } : {}), ...(freePlanModelRefusal ? { "x-lcode-cursor-model-refusal": "true" } : {}) }',
    );
    source = replacePinned(
      source,
      'name: "Enterprise",',
      'name: "Enterprise", billingRole: "included",',
    );
    source = replacePinned(
      source,
      'name: weekly ? "Weekly"',
      'billingRole: "included", name: weekly ? "Weekly"',
    );
    for (const name of ["Cursor Models", "Other Models"])
      source = replacePinned(
        source,
        `name: "${name}", used:`,
        `name: "${name}", billingRole: "included", used:`,
      );
    // 固定分支中的 aside 表示该计费路径只展示，Host 不再按新窗口显示名猜测。
    return source.replaceAll('name: "On-demand",', 'name: "On-demand", billingRole: "on-demand",');
  }
  if (path === "devin/index.mjs") {
    source = patchDevinCallIds(patchDevinFrames(source));
    // 厂商新增的截断提示会伪造正文和成功终态；保留已到达的文本，把 EOF 交给 Runtime 恢复。
    source = replacePinnedRegion(
      source,
      "      if (said && tools < 0 && stop !== 10) yield { error, cutShort:",
      "      return\n",
      "      yield { error }\n",
    );
    source = replacePinnedRegion(
      source,
      "    else if (e.cutShort) {",
      " else if (e.error) {",
      "   ",
    );
    source = replacePinned(
      source,
      'import { gunzipSync, gzipSync } from "node:zlib"',
      'import { gunzipSync, gzipSync, gzip } from "node:zlib"\nimport { promisify } from "node:util"',
    );
    source = replacePinned(
      source,
      "const GZIP_AT = 8 << 10",
      `const gzipRequest = promisify(gzip)
async function encodeConnectRequest(message) {
  const compressed = message.byteLength > 8192
  const payload = compressed ? await gzipRequest(message) : message
  const body = Buffer.alloc(5 + payload.length)
  body[0] = compressed ? 1 : 0
  body.writeUInt32BE(payload.length, 1)
  body.set(payload, 5)
  return { body, headers: compressed ? { "Connect-Content-Encoding": "gzip" } : {} }
}
const GZIP_AT = 8 << 10`,
    );
    source = replacePinned(
      source,
      "const body = frame(msg)",
      "const { body } = await encodeConnectRequest(msg)",
    );
    source = replacePinned(
      source,
      "  if (first.value.end) {",
      "  if (first.value.end) {\n    await fr.return?.()",
    );
    source = replacePinnedRegion(
      source,
      "  // 先等到实际内容或错误",
      "// TOO_LONG_AT is",
      `  const source = events(prepend(first.value, fr), uid)
  let head
  try { head = await source.next() }
  catch (e) { await fr.return?.(); return { status: 502, message: "the reply broke off: " + e.message } }
  if (head.done || head.value.error) {
    await source.return?.()
    await fr.return?.()
    return head.value?.error ?? { status: 502, message: "an empty reply" }
  }
  const it = (async function* () {
    try { yield head.value; yield* source }
    finally { await source.return?.(); await fr.return?.() }
  })()
  return { it, sentAt, cancel: () => fr.return?.() }
}

`,
    );
    // 0.1.44 将窗口诊断从单次流函数分离；保留 helpers 与取消句柄，签名失败交回 Host。
    source = replacePinnedRegion(
      source,
      '  if (r.code === "invalid_argument" && sentOf.get(msg)?.signed && !signal?.aborted) {',
      '  if (r.code === "invalid_argument") r = tooLongFor',
      "",
    );
    source = replacePinned(
      source,
      "return { it: keep ? keptAfter(r.it, keep, { key, server, msg, sentAt: r.sentAt }) : r.it, uid }",
      "return { it: keep ? keptAfter(r.it, keep, { key, server, msg, sentAt: r.sentAt }) : r.it, uid, cancel: r.cancel }",
    );
    // 两种流的取消都要触及真实 reader；新版 Chat 将错误终态移到了 send 中。
    const cancel = "    cancel() {\n      it.return?.()\n    },";
    if (source.split(cancel).length !== 3) throw new Error("Pinned Devin cancel exits changed");
    source = source.replaceAll(
      cancel,
      "    async cancel() {\n      await rt.cancel?.()\n      await it.return?.()\n    },",
    );
    source = replacePinned(
      source,
      "        ctl.close()\n      }\n    },",
      "        await rt.cancel?.()\n        await it.return?.()\n        ctl.close()\n      }\n    },",
    );
    source = replacePinned(
      source,
      "const send = (ctl, e, extra = null) => {",
      "const send = async (ctl, e, extra = null) => {",
    );
    source = replacePinned(
      source,
      "      ctl.close()\n    }\n  }\n  // A Gemini step",
      "      await rt.cancel?.()\n      await it.return?.()\n      ctl.close()\n    }\n  }\n  // A Gemini step",
    );
    source = replacePinned(
      source,
      "          send(ctl, first, geminiExtra",
      "          await send(ctl, first, geminiExtra",
    );
    source = replacePinned(
      source,
      "for (const q of rest) send(ctl, q)",
      "for (const q of rest) await send(ctl, q)",
    );
    // 后台 cache ping 也是模型请求；路由单次派发不能由插件选项绕过。
    return replacePinned(
      source,
      "const on = keepOn()",
      "const on = !init.routingSingleAttempt && keepOn()",
    );
  }
  if (path === "zed/index.mjs") {
    source = replacePinned(
      source,
      "function move(s, org, plan) {",
      "async function move(s, org, plan) {",
    );
    source = replacePinned(
      source,
      "  if (s.save && s.auth) Promise.resolve(s.save(withOrg(s.auth, org, plan))).catch(() => {})",
      "",
    );
    source = replacePinned(
      source,
      "async function move(s, org, plan) {",
      "async function move(s, org, plan) {\n  if (s.save && s.auth) await s.save(withOrg(s.auth, org, plan))",
    );
    source = source.replaceAll("    move(s, org, plan)", "    await move(s, org, plan)");
    source = replacePinned(
      source,
      "  move(s, org, planOf(me, org))",
      "  await move(s, org, planOf(me, org))",
    );
    source = source.replaceAll(
      "await save(withOrg(auth, org, plan)).catch(() => {})",
      "await save(withOrg(auth, org, plan))",
    );
    source = source.replaceAll(
      "await save(withOrg(auth, s.org, plan)).catch(() => {})",
      "await save(withOrg(auth, s.org, plan))",
    );
    // 请求副本可补 is_error 和转换 system，但不能反向修改原 transcript。
    source = replacePinned(
      source,
      "function providerRequest(wire, req, model) {",
      "function providerRequest(wire, req, model) {\n  req = structuredClone(req)",
    );
    source = replacePinned(
      source,
      "if (!renewed && stale(res.status, res.headers)) {",
      "if (!renewed && stale(res.status, res.headers)) {\n      if (init?.routingSingleAttempt) { await modelToken(s, true); return res }",
    );
    source = replacePinned(
      source,
      "if (res.status === 402 && !moved)",
      "if (!init?.routingSingleAttempt && res.status === 402 && !moved)",
    );
    source = replacePinned(
      source,
      "export async function ZedAuthPlugin({ client } = {}) {",
      `async function selectOrganization(auth, save) {
  const s = stateOf(auth)
  if (!s?.org) return s
  const me = parse(await cloud("GET", "/client/users/me", s))
  if (!me || typeof me !== "object" || !Array.isArray(me.organizations)) throw new Error("Zed: an unreadable organization list")
  const org = orgOf(me, s.org), plan = planOf(me, org)
  if (save && (org !== s.org || plan !== s.plan)) await save(withOrg(auth, org, plan))
  return { ...s, org, plan }
}
export async function ZedAuthPlugin({ client } = {}) {`,
    );
    return replacePinned(
      source,
      "if (!l || Date.now() - l.at > MODELS_TTL) {",
      "if (!l || Date.now() - l.at > MODELS_TTL) {\n          Object.assign(s, await selectOrganization(auth, save))",
    );
  }
  return undefined;
}
