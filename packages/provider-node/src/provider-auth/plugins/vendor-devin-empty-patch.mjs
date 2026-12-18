import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

/** usage 不是模型内容；在成功头之前检查，重试仍归原 Runner，不能在这里重发 POST。 */
export function patchDevinFrames(source) {
  // async generator.return 会排在 pending read 后；先取消 reader，才能真正中断等待并归还句柄。
  source = replacePinnedRegion(
    source,
    "async function* frames(body) {",
    "// ---- the request",
    String.raw`function frames(body) {
  if (!body) return (async function* () {})()
  const reader = body.getReader()
  let released = false
  const iterator = (async function* () {
    let buf = new Uint8Array(0)
    try {
      for (;;) {
        while (buf.length >= 5) {
          const n = new DataView(buf.buffer, buf.byteOffset).getUint32(1)
          if (n > 64 << 20) throw new Error("a malformed stream")
          if (buf.length < 5 + n) break
          const flags = buf[0]
          let data = buf.slice(5, 5 + n)
          buf = buf.slice(5 + n)
          if (flags & 1) data = new Uint8Array(gunzipSync(data))
          yield { end: !!(flags & 2), data }
        }
        // 保留新版静默超时；直接 reader.read 会让旧取消补丁覆盖上游的 504 与连接回收。
        const { value, done } = await quietRead(reader)
        if (done) {
          if (buf.length) throw new Error("unexpected EOF")
          return
        }
        const next = new Uint8Array(buf.length + value.length)
        next.set(buf); next.set(value, buf.length); buf = next
      }
    } finally {
      try { await reader.cancel() }
      finally { released = true; reader.releaseLock() }
    }
  })()
  return {
    next: () => iterator.next(),
    async return() {
      try { if (!released) await reader.cancel() }
      finally { await iterator.return() }
      return { done: true }
    },
    [Symbol.asyncIterator]() { return this },
  }
}

`,
  );
  return source;
}

/**
 * 根因：旧版 dv_ base64url 会把 Devin 的长 tool call ID 扩到 >64 字符，切到 OpenAI Responses API 时触发 string_above_max_length（plugins 440be0051 / #2577）。
 * 修复依据：采用无状态 dx_ 十六进制字节压缩保持所有常规 ID <=64 字符；超限极端形状仅走进程内有界 dh_ 内存映射（严禁 Worker 写磁盘或 console.error），并兼容解码历史长 dv_ ID。
 */
export function patchDevinCallIds(source) {
  source = replacePinned(
    source,
    `const SAFE_ID = /^[A-Za-z0-9_-]+$/
const outID = (id) => (SAFE_ID.test(id) && !id.startsWith("dv_") ? id : "dv_" + Buffer.from(id).toString("base64url"))
const inID = (id) => {
  if (typeof id !== "string" || !id.startsWith("dv_") || !SAFE_ID.test(id)) return id
  const raw = Buffer.from(id.slice(3), "base64url").toString()
  return raw && outID(raw) === id ? raw : id
}`,
    `const SAFE_ID = /^[A-Za-z0-9_-]+$/
const ID_MAX = 64
const HASH_LEN = 24
const dvLegacy = (id) => "dv_" + Buffer.from(id).toString("base64url")
const HEX_RUN = /(?:[0-9a-f]{2}){4,}/g
const dxOf = (id) => {
  const out = []
  const put = (bytes, hex) => {
    for (let i = 0; i < bytes.length; i += 127) {
      const part = bytes.subarray(i, i + 127)
      out.push(Buffer.from([(hex ? 0x80 : 0) | part.length]), part)
    }
  }
  let at = 0
  for (const m of id.matchAll(HEX_RUN)) {
    if (m.index > at) put(Buffer.from(id.slice(at, m.index)), false)
    put(Buffer.from(m[0], "hex"), true)
    at = m.index + m[0].length
  }
  if (at < id.length) put(Buffer.from(id.slice(at)), false)
  return "dx_" + Buffer.concat(out).toString("base64url")
}
const dxRaw = (id) => {
  const b = Buffer.from(id.slice(3), "base64url")
  const out = []
  for (let i = 0; i < b.length; ) {
    const n = b[i] & 0x7f
    if (!n || i + 1 + n > b.length) return null
    const part = b.subarray(i + 1, i + 1 + n)
    out.push(b[i] & 0x80 ? Buffer.from(part.toString("hex")) : part)
    i += 1 + n
  }
  const raw = Buffer.concat(out).toString()
  return raw && dxOf(raw) === id ? raw : null
}
const idCache = new Map()
const rememberID = (enc, raw) => {
  if (idCache.has(enc)) idCache.delete(enc)
  else if (idCache.size >= 1000) idCache.delete(idCache.keys().next().value)
  idCache.set(enc, raw)
}
const outID = (id) => {
  if (typeof id !== "string") return id
  if (id.length <= ID_MAX && SAFE_ID.test(id) && !/^d[vxh]_/.test(id)) return id
  const b64 = Buffer.from(id).toString("base64url")
  if (b64.length + 3 <= ID_MAX) return "dv_" + b64
  const dx = dxOf(id)
  if (dx.length <= ID_MAX) return dx
  const enc = "dh_" + createHash("sha256").update(id).digest("base64url").slice(0, HASH_LEN)
  rememberID(enc, id)
  return enc
}
const inID = (id) => {
  if (typeof id !== "string" || !SAFE_ID.test(id)) return id
  if (id.startsWith("dx_")) return dxRaw(id) ?? id
  if (id.startsWith("dh_")) return idCache.get(id) ?? id
  if (!id.startsWith("dv_")) return id
  const raw = Buffer.from(id.slice(3), "base64url").toString()
  return raw && dvLegacy(raw) === id ? raw : id
}`,
  );
  return replacePinned(
    source,
    "freeIDs, outID, inID,",
    "freeIDs, outID, inID, dxOf, forgetIDs: () => idCache.clear(),",
  );
}

export function patchDevinEmptyReply(source) {
  source = patchDevinFrames(source);
  source = replacePinned(
    source,
    "  if (!usage.output) usage.output = Math.floor((said + 3) / 4)",
    '  if (!said && tools < 0) {\n    yield { error: { status: 502, message: "an empty reply (Devin returned no text, reasoning or tool call)" } }\n    return\n  }\n  if (!usage.output) usage.output = Math.floor((said + 3) / 4)',
  );
  source = replacePinnedRegion(
    source,
    "  let replay = first",
    '  const id = "chatcmpl-"',
    String.raw`  // 首个有效事件到达前不发布 200；原帧迭代器最终必须归还 reader。
  const source = events((async function* () { yield first.value; yield* fr })())
  let head
  try { head = await source.next() }
  catch (e) { await fr.return?.(); return errorResponse({ status: 502, message: "the reply broke off: " + e.message }) }
  if (head.done || head.value.error) {
    await source.return?.()
    await fr.return?.()
    return errorResponse(head.value?.error ?? { status: 502, message: "an empty reply" })
  }
  const it = (async function* () {
    try { yield head.value; yield* source }
    finally { await source.return?.(); await fr.return?.() }
  })()
`,
  );
  source = replacePinned(
    source,
    "  if (first.value.end) {",
    "  if (first.value.end) {\n    await fr.return?.()",
  );
  source = replacePinned(
    source,
    "        ctl.close()\n      }\n    },\n    cancel() {",
    "        await it.return?.()\n        ctl.close()\n      }\n    },\n    cancel() {",
  );
  return replacePinned(
    source,
    "    cancel() {\n      it.return?.()\n    },",
    "    async cancel() {\n      await fr.return?.()\n      await it.return?.()\n    },",
  );
}
