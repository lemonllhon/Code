import { replacePinned } from "./vendor-source-patch.mjs";
import { patchQoderP1 } from "./vendor-qoder-p1-1218-patch.mjs";

/** 仅对无自有工具的对象 schema 使用一次供应商工具；返回参数作为正文，不进入工具执行器。 */
export function patchQoderOutput(source) {
  source = replacePinned(
    source,
    "function qoderBody(chat, m, named",
    String.raw`const requestedFormat = Symbol("lcode.qoder.output")
function prepareOutput(chat) {
  const format = chat.response_format
  if (!format || !["json_schema", "json_object"].includes(format.type)) return chat
  const schema = format.json_schema?.schema ?? format.schema
  if (format.type === "json_schema" && schema?.type === "object" &&
      (chat.tool_choice === "none" || !chat.tools?.some(t => t?.type === "function" && t.function?.name))) {
    const fn = { name: "StructuredOutput", description: "Return the answer exactly once as the arguments of this tool.", parameters: schema }
    return { ...chat, [requestedFormat]: true, tools: [{ type: "function", function: fn }], tool_choice: "required" }
  }
  const instruction = schema ? "Return only JSON matching this schema: " + JSON.stringify(schema) : "Return only a JSON object."
  return { ...chat, messages: [...(chat.messages ?? []), { role: "system", content: instruction }] }
}
async function* formattedEvents(it, first) {
  let index
  let received = false
  try {
    for (let r = first; !r.done; r = await it.next()) {
      const e = r.value
      if (e.tool) {
        if (index === undefined && e.tool.name === "StructuredOutput") {
          index = e.tool.index
          if (e.tool.args) { received = true; yield { text: e.tool.args } }
        }
      } else if (e.args) {
        if (index !== undefined && index === e.args.index && e.args.text) { received = true; yield { text: e.args.text } }
      } else if (e.stop && !received) {
        yield { error: { status: 502, message: "Qoder did not return the requested structured output" } }
        return
      } else if (e.stop) yield { ...e, stop: e.stop === "tool_calls" ? "stop" : e.stop }
      else if (!e.text) yield e
    }
  } finally { await it.return?.() }
}
function qoderBody(chat, m, named`,
  );
  source = replacePinned(
    source,
    "chat = JSON.parse(await bodyText(input, init))",
    "chat = prepareOutput(JSON.parse(await bodyText(input, init)))",
  );
  source = replacePinned(
    source,
    "  const created = Math.floor(Date.now() / 1000)\n  if (first.value?.error)",
    `  const created = Math.floor(Date.now() / 1000)
  if (chat[requestedFormat]) { it = formattedEvents(it, first); first = await it.next() }
  if (first.value?.error)`,
  );
  // 只有授权表单明确保存的当前账号设置能同意积分，不从模型请求或调用者 headers 读取。
  source = replacePinned(
    source,
    '  const h = cosyHeaders(url, u, body, site)\n  delete h["Cosy-ClientIp"]',
    '  const h = cosyHeaders(url, u, body, site)\n  if (["qoder", "qoder-cn"].includes(site.id) && u.qoderPaidCredits === true) h["Cosy-Paid-Confirmed"] = "true"\n  delete h["Cosy-ClientIp"]',
  );
  // 额度拒绝可能使用 403；分类须先于通用登录过期分支，不能触发续期或自动扣积分。
  source = replacePinned(
    source,
    "  if (QUOTA_CODES.has(code))",
    String.raw`  if (code === "145" || code === "146" || ((status === 401 || status === 403) && /\b(?:daily allowance exhausted|billing daily count exceeded|user quota exhausted)\b/i.test(msg))) {
    return { status: 429, message: "usage limit reached: " + msg, signIn: "", allowance: true }
  }
  if (QUOTA_CODES.has(code))`,
  );
  source = replacePinned(
    source,
    'retryAfter, type = "qoder_error", code = status })',
    'retryAfter, type = "qoder_error", code = status, allowance = false })',
  );
  source = replacePinned(
    source,
    '...(signIn ? { "X-Magpie-Sign-In": signIn } : {}),\n      ...(retryAfter',
    '...(signIn ? { "X-Magpie-Sign-In": signIn } : {}),\n      ...(allowance ? { "x-lcode-qoder-allowance": "exhausted" } : {}),\n      ...(retryAfter',
  );
  // 供应商 credits 是折后实际扣分；未知不当零，后续仅带 token 的帧不能抹掉上次有效读数。
  source = replacePinned(
    source,
    "    if (u)\n      usage = {\n        prompt_tokens:",
    `    if (u)
      usage = {
        ...(typeof u.credits === "number" && Number.isFinite(u.credits) && u.credits >= 0
          ? { credit: u.credits } : usage?.credit !== undefined ? { credit: usage.credit } : {}),
        prompt_tokens:`,
  );
  return patchQoderP1(source);
}
