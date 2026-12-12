import { replacePinned } from "./vendor-source-patch.mjs";
import { patchKiroBonus } from "./vendor-kiro-bonus-patch.mjs";

export function patchKiroRuntime(source) {
  source = patchKiroBonus(source);
  // 区域明细是合计的组成部分；不可将用尽的一块区域再次当作整个账号的硬限制。
  source = replacePinned(
    source,
    "name: `${n} (${r.region})`, aside: true",
    'name: `${n} (${r.region})`, aside: true, kind: "informational"',
  );
  source = replacePinned(
    source,
    'display: "couldn\'t be read", aside: true',
    'display: "couldn\'t be read", aside: true, kind: "informational", quality: "partial"',
  );
  source = replacePinned(
    source,
    'display: "not enabled", aside: true',
    'display: "not enabled", aside: true, kind: "informational"',
  );
  // 有合计上限时月度行只展示套餐份额；限定区域读取失败也不能伪造 100% 已用。
  source = replacePinned(
    source,
    'unit: "credits", span: 30 * 24 * 3600, aside: true })',
    'unit: "credits", span: 30 * 24 * 3600, aside: true, kind: "informational" })',
  );
  source = replacePinned(
    source,
    'name: monthName ?? "Credits", used: 100, display: `${why}',
    'name: monthName ?? "Credits", ...(reads.find(r => r.region === only)?.error ? { quality: "partial" } : { used: 100 }), display: `${why}',
  );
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
      "const res = await paced(a, JSON.stringify(out), signal)",
      "const res = await paced(a, JSON.stringify(out), signal, singleAttempt)",
    ],
    [
      "  if (res.status === 403) {\n    await res.body?.cancel()",
      "  if (!singleAttempt && res.status === 403) {\n    await res.body?.cancel()",
    ],
    [
      "if (res.status === 403 && a.key && creds.refuse)",
      "if (!singleAttempt && res.status === 403 && a.key && creds.refuse)",
    ],
    [
      "    creds.spend(a.key, a.region)",
      "    creds.spend(a.key, a.region)\n    if (singleAttempt) return f",
    ],
    [
      "return generate(creds.reading(getAuth), (await getAuth()) ?? auth, req, init.signal, sessionOf(input, init))",
      "return generate(creds.reading(getAuth), (await getAuth()) ?? auth, req, init.signal, sessionOf(input, init), init.routingSingleAttempt === true)",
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
