import { replacePinned } from "./vendor-source-patch.mjs";

const NORMALIZE_PARTS_CODE = String.raw`
// 原因：WorkBuddy /v2/chat/completions 仅支持 text/image_url，历史含 file/document/input_audio 会永久 400/11101（plugins c4bd423f5）。
const FILE_TEXT_MAX = 64 * 1024
const TEXT_MIMES = new Set([
  "application/json", "application/ld+json", "application/xml", "application/xhtml+xml",
  "application/yaml", "application/x-yaml", "application/toml", "application/javascript",
  "application/x-javascript", "application/typescript", "application/x-sh", "application/x-shellscript",
  "application/sql", "application/graphql", "application/csv", "application/x-ndjson", "application/jsonl",
])
const TEXT_EXTS = new Set([
  ".txt", ".md", ".markdown", ".json", ".jsonl", ".ndjson", ".yaml", ".yml", ".toml", ".xml",
  ".html", ".htm", ".css", ".scss", ".less", ".csv", ".tsv", ".ini", ".cfg", ".conf", ".env",
  ".log", ".sql", ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd", ".py", ".js", ".mjs",
  ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx", ".go", ".rs", ".java", ".kt", ".kts", ".c", ".h",
  ".cc", ".cpp", ".cxx", ".hpp", ".cs", ".rb", ".php", ".swift", ".scala", ".lua", ".r", ".pl",
  ".ex", ".exs", ".erl", ".hs", ".ml", ".clj", ".dart", ".zig", ".nim", ".vue", ".svelte",
  ".proto", ".graphql", ".gql", ".tf", ".hcl", ".diff", ".patch", ".gitignore", ".dockerfile", ".makefile",
])
const TEXT_BASENAMES = new Set(["makefile", "dockerfile", "readme", "license"])
function wbIsTextFile(mime, name) {
  const m = String(mime ?? "").toLowerCase().split(";")[0].trim()
  if (m) {
    if (m.startsWith("text/") || TEXT_MIMES.has(m) || m.endsWith("+json") || m.endsWith("+xml")) return true
    if (m !== "application/octet-stream") return false
  }
  const base = String(name ?? "").replace(/^.*[/\\]/, "").toLowerCase()
  if (!base) return false
  if (TEXT_BASENAMES.has(base)) return true
  const dot = base.lastIndexOf(".")
  return dot >= 0 && TEXT_EXTS.has(base.slice(dot))
}
function wbFormatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ""
  if (bytes < 1024) return String(bytes) + " B"
  if (bytes < 1024 * 1024) return String(Math.round(bytes / 1024)) + " KB"
  return (bytes / (1024 * 1024)).toFixed(1) + " MB"
}
function wbParseDataUrl(raw) {
  if (!raw.startsWith("data:")) return null
  const comma = raw.indexOf(",")
  if (comma < 0) return null
  const parts = raw.slice(5, comma).split(";")
  const isBase64 = parts.some((x) => x.trim().toLowerCase() === "base64")
  return { mime: (parts[0] || "").trim().toLowerCase(), isBase64, payload: raw.slice(comma + 1) }
}
function wbBase64ByteLength(b64) {
  let len = 0, pad = 0
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i)
    if (c === 32 || c === 10 || c === 13 || c === 9) continue
    len++
    if (c === 61) pad++
  }
  return len ? Math.max(0, Math.floor((len * 3) / 4) - Math.min(pad, 2)) : 0
}
function wbDecodeBase64Prefix(b64, maxBytes) {
  const maxChars = Math.ceil((maxBytes + 4) / 3) * 4
  const clean = /[\s]/.test(b64) ? b64.replace(/\s+/g, "") : b64
  if (!clean || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) return null
  const slice = clean.length > maxChars ? clean.slice(0, maxChars) : clean
  const buf = Buffer.from(slice, "base64")
  return { buf: buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf, truncated: clean.length > maxChars || buf.length > maxBytes }
}
function wbDecodeUtf8Strict(buf, truncated) {
  if (buf.includes(0)) return null
  const dec = new TextDecoder("utf-8", { fatal: true })
  const maxTrim = truncated ? Math.min(3, buf.length) : 0
  for (let trim = 0; trim <= maxTrim; trim++) {
    try { return dec.decode(trim ? buf.subarray(0, buf.length - trim) : buf) } catch { if (trim === maxTrim) return null }
  }
  return null
}
function wbFormatTextFile(name, text, truncated, totalBytes) {
  const head = name ? "[file: " + name + "]\n" : "[file]\n"
  const tail = truncated ? "\n...[truncated" + (totalBytes ? ", " + wbFormatByteSize(totalBytes) + " total" : "") + "]" : ""
  return { type: "text", text: head + text + tail }
}
function wbNormalizeFilePart(p) {
  const f = p.type === "file" && p.file && typeof p.file === "object" ? p.file : p
  const src = p.type === "document" && p.source && typeof p.source === "object" ? p.source : null
  const str = (v) => (typeof v === "string" ? v.trim() : "")
  const name = str(f.filename) || str(f.name) || str(p.filename) || str(p.title)
  const rawData = typeof f.file_data === "string" ? f.file_data : typeof p.file_data === "string" ? p.file_data : typeof src?.data === "string" ? src.data : ""
  const fileId = str(f.file_id) || str(p.file_id) || str(src?.file_id)
  const fileUrl = str(f.file_url) || str(f.url) || str(p.file_url) || str(p.url) || str(src?.url)
  let mime = str(f.mime_type) || str(f.media_type) || str(p.mime_type) || str(p.media_type) || str(src?.media_type)
  if (src?.type === "text" && rawData) {
    const bytes = Buffer.byteLength(rawData, "utf8")
    if (bytes <= FILE_TEXT_MAX) return wbFormatTextFile(name, rawData, false, bytes)
    const cut = wbDecodeUtf8Strict(Buffer.from(rawData, "utf8").subarray(0, FILE_TEXT_MAX), true) ?? rawData.slice(0, FILE_TEXT_MAX)
    return wbFormatTextFile(name, cut, true, bytes)
  }
  let byteSize = -1
  if (rawData) {
    const parsed = wbParseDataUrl(rawData)
    if (parsed) {
      if (!mime && parsed.mime) mime = parsed.mime
      if (!parsed.isBase64) {
        let decoded = parsed.payload
        try { decoded = decodeURIComponent(parsed.payload) } catch {}
        if (wbIsTextFile(mime, name) && !decoded.includes("\0")) {
          const bytes = Buffer.byteLength(decoded, "utf8")
          if (bytes <= FILE_TEXT_MAX) return wbFormatTextFile(name, decoded, false, bytes)
          const cut = wbDecodeUtf8Strict(Buffer.from(decoded, "utf8").subarray(0, FILE_TEXT_MAX), true) ?? decoded.slice(0, FILE_TEXT_MAX)
          return wbFormatTextFile(name, cut, true, bytes)
        }
        byteSize = Buffer.byteLength(decoded, "utf8")
      } else {
        byteSize = wbBase64ByteLength(parsed.payload)
        if (wbIsTextFile(mime, name)) {
          const d = wbDecodeBase64Prefix(parsed.payload, FILE_TEXT_MAX)
          const text = d ? wbDecodeUtf8Strict(d.buf, d.truncated) : null
          if (text !== null) return wbFormatTextFile(name, text, d.truncated, byteSize)
        }
      }
    } else {
      byteSize = wbBase64ByteLength(rawData)
      if (wbIsTextFile(mime, name)) {
        const d = wbDecodeBase64Prefix(rawData, FILE_TEXT_MAX)
        const text = d ? wbDecodeUtf8Strict(d.buf, d.truncated) : null
        if (text !== null) return wbFormatTextFile(name, text, d.truncated, byteSize)
      }
    }
  }
  const meta = []
  if (name) meta.push(name)
  if (mime) meta.push(mime)
  if (byteSize >= 0) meta.push(wbFormatByteSize(byteSize))
  if (!rawData && fileId) meta.push("file_id=" + fileId)
  if (!rawData && fileUrl) meta.push(fileUrl)
  if (!meta.length) meta.push(p.type || "file")
  return { type: "text", text: "[attachment: " + meta.join(", ") + "]" }
}
function wbNormalizePart(p) {
  if (typeof p === "string") return { type: "text", text: p }
  if (!p || typeof p !== "object") return null
  if (p.type === "text" || p.type === "image_url") return p
  if (p.type === "input_text" || p.type === "output_text") return { type: "text", text: typeof p.text === "string" ? p.text : "" }
  if (p.type === "input_image") {
    if (typeof p.image_url === "string" && p.image_url) return { type: "image_url", image_url: { url: p.image_url, ...(p.detail ? { detail: p.detail } : {}) } }
    if (p.image_url && typeof p.image_url === "object" && typeof p.image_url.url === "string" && p.image_url.url) return { type: "image_url", image_url: p.image_url }
    if (typeof p.url === "string" && p.url) return { type: "image_url", image_url: { url: p.url, ...(p.detail ? { detail: p.detail } : {}) } }
    return { type: "text", text: "[attachment: image" + (p.file_id ? ", file_id=" + p.file_id : "") + "]" }
  }
  if (p.type === "file" || p.type === "input_file" || p.type === "document") return wbNormalizeFilePart(p)
  if (p.type === "input_audio" || p.type === "audio") {
    const a = p.input_audio && typeof p.input_audio === "object" ? p.input_audio : p.audio && typeof p.audio === "object" ? p.audio : p
    const meta = ["audio"]
    if (typeof a.format === "string" && a.format.trim()) meta.push(a.format.trim())
    if (typeof a.data === "string" && a.data) meta.push(wbFormatByteSize(wbBase64ByteLength(a.data)))
    return { type: "text", text: "[attachment: " + meta.join(", ") + "]" }
  }
  return { type: "text", text: "[unsupported content: " + (typeof p.type === "string" && p.type ? p.type : "unknown") + "]" }
}
function normalizeParts(messages) {
  let changed = false
  for (const m of messages) {
    if (!Array.isArray(m?.content)) continue
    let here = false
    for (const p of m.content) {
      if (!p || typeof p !== "object" || (p.type !== "text" && p.type !== "image_url")) { here = true; break }
    }
    if (!here) continue
    const out = []
    for (const p of m.content) { const n = wbNormalizePart(p); if (n) out.push(n) }
    m.content = out.length ? out : [{ type: "text", text: "" }]
    changed = true
  }
  return changed
}
`;

const UNDSML_CODE = String.raw`
// 原因：WorkBuddy DeepSeek 模型在工具调用被上游截断时偶发返回仅含 DSML 闭合标签的 200 回复（plugins b8208b7b0）。
const DSML_CLOSE = "<\\s*\\/\\s*[|｜][\\s|｜]*DSML[\\s|｜]*[A-Za-z_]+\\s*>"
const DSML_RESIDUE_LINE = new RegExp("^\\s*(?:" + DSML_CLOSE + "\\s*)+$")
const DSML_CLOSE_START = "<(?:\\s*(?:\\/(?:\\s*(?:[|｜](?:[\\s|｜]*(?:D(?:S(?:M(?:L(?:[\\s|｜]*(?:[A-Za-z_]+(?:\\s*>?)?)?)?)?)?)?)?)?)?)?)?)?"
const DSML_RESIDUE_SO_FAR = new RegExp("^\\s*(?:" + DSML_CLOSE + "\\s*)*(?:" + DSML_CLOSE_START + ")?$")
const DSML_CUT = "the model's tool call, written as text, was cut short; it is not sent on as the answer"
const wbFilled = (v) => v != null && v !== "" && !(Array.isArray(v) && !v.length)
const wbHasCall = (o) => (Array.isArray(o?.tool_calls) ? o.tool_calls.length > 0 : !!o?.tool_calls) || (o?.function_call != null && o.function_call !== "" && !(typeof o.function_call === "object" && !Object.keys(o.function_call).length))
const wbOffersTools = (chat) => (Array.isArray(chat?.tools) && chat.tools.length > 0) || (Array.isArray(chat?.functions) && chat.functions.length > 0)
function dsmlText() {
  let cur = "", passing = false, pre = ""
  const st = { visible: false, dropped: 0 }
  const take = (text, end) => {
    let out = ""
    for (const piece of text.split(/(\n)/)) {
      if (!piece) continue
      if (piece === "\n") {
        if (passing) out += "\n"
        else if (DSML_RESIDUE_LINE.test(cur)) st.dropped++
        else out += cur + "\n"
        cur = ""; passing = false; continue
      }
      if (passing) { out += piece; continue }
      cur += piece
      if (!DSML_RESIDUE_SO_FAR.test(cur)) { out += cur; cur = ""; passing = true }
    }
    if (end && !passing && cur) {
      if (DSML_RESIDUE_LINE.test(cur)) st.dropped++
      else out += cur
      cur = ""
    }
    if (st.visible) return out
    pre += out
    if (!/\S/.test(pre)) return ""
    st.visible = true; out = pre; pre = ""
    return out
  }
  return { st, push: (text) => take(text, false), end: () => take("", true), rest() { const r = pre; pre = ""; return r } }
}
function dsmlCutError(site) {
  return { message: site.name + ": " + DSML_CUT, type: "api_error", code: null, status: 502 }
}
async function undsml(res, site) {
  const type = res.headers.get("content-type") ?? ""
  if (!res.body || res.status >= 400) return res
  const headers = new Headers(res.headers)
  headers.delete("content-length"); headers.delete("content-encoding")
  if (!/event-stream/i.test(type)) {
    if (!/json/i.test(type)) return res
    const text = await res.text()
    const again = (t, status = res.status) => new Response(t, { status, statusText: status === res.status ? res.statusText : "Bad Gateway", headers })
    let v
    try { v = JSON.parse(text) } catch { return again(text) }
    const choices = Array.isArray(v?.choices) ? v.choices : []
    const msg = choices.length === 1 ? choices[0]?.message : null
    if (typeof msg?.content !== "string" || !/DSML/.test(msg.content)) return again(text)
    const t = dsmlText()
    const said = t.push(msg.content) + t.end()
    if (!t.st.dropped) return again(text)
    if (!t.st.visible && !wbHasCall(msg) && choices[0].finish_reason !== "content_filter") {
      headers.set("content-type", "application/json")
      return again(JSON.stringify({ error: dsmlCutError(site) }), 502)
    }
    msg.content = t.st.visible ? said : t.rest()
    return again(JSON.stringify(v))
  }
  const dec = new TextDecoder(), enc = new TextEncoder(), t = dsmlText()
  let rest = "", called = false, ended = false, cut = false
  const chunkOf = (ev) => {
    const m = /^data:\s?(.*)$/m.exec(ev)
    if (!m || m[1] === "[DONE]") return null
    try { const v = JSON.parse(m[1]); return v && typeof v === "object" ? v : null } catch { return null }
  }
  const cutFrame = () => "data: " + JSON.stringify({ error: dsmlCutError(site) })
  const judge = (finish) => { ended = true; return !t.st.visible && t.st.dropped > 0 && !called && finish !== "content_filter" }
  const event = (ev) => {
    if (cut) return /^data:\s?\[DONE\]/m.test(ev) ? [ev] : []
    if (/^data:\s?\[DONE\]/m.test(ev)) {
      if (ended) return [ev]
      const tail = t.end()
      if (judge(null)) { cut = true; return [cutFrame(), ev] }
      const left = tail + t.rest()
      return left ? ["data: " + JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: left }, finish_reason: null }] }), ev] : [ev]
    }
    const v = chunkOf(ev)
    if (!v || !Array.isArray(v.choices) || v.choices.length !== 1 || ended) return [ev]
    const c = v.choices[0], d = c?.delta
    if (wbHasCall(d)) called = true
    const finish = c?.finish_reason, named = finish != null && finish !== ""
    const had = typeof d?.content === "string" && d.content !== ""
    let said = had ? t.push(d.content) : ""
    if (named) {
      said += t.end()
      if (judge(finish)) { cut = true; return [cutFrame()] }
      said += t.rest()
    }
    if (!had && !said) return [ev]
    d.content = said
    if (!said) {
      const others = Object.keys(d).filter((k) => k !== "role" && k !== "content" && wbFilled(d[k]))
      if (!others.length && !named && !wbFilled(v.usage) && !wbFilled(c.logprobs)) return []
    }
    return ["data: " + JSON.stringify(v)]
  }
  const body = res.body.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      rest = (rest + dec.decode(chunk, { stream: true })).replace(/\r\n/g, "\n")
      const evs = rest.split("\n\n"); rest = evs.pop()
      const out = evs.flatMap(event)
      if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
    },
    flush(ctl) {
      rest += dec.decode()
      const out = rest.trim() ? event(rest) : []
      if (!ended && !cut) {
        const tail = t.end()
        if (judge(null)) out.push(cutFrame())
        else { const left = tail + t.rest(); if (left) out.push("data: " + JSON.stringify({ object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: left }, finish_reason: null }] })) }
      }
      if (out.length) ctl.enqueue(enc.encode(out.map((e) => e + "\n\n").join("")))
    },
  }))
  return new Response(body, { status: res.status, statusText: res.statusText, headers })
}
`;

export function patchWorkBuddyDecember18(source) {
  // 1. 开放 workbuddy-ai 每日签到（plugins 1b7cddca5）。
  source = replacePinned(
    source,
    `      ...(site.ai ? {} : {
        async checkin(getAuth) {`,
    `      ...({
        async checkin(getAuth) {`,
  );
  // 2. Chat Completions 非 text/image_url 内容块归一化（plugins c4bd423f5），不触碰 /v1/messages。
  source = replacePinned(
    source,
    "function systemOn(b) {\n  if (!Array.isArray(b?.messages) || !b.messages.length) return false\n  let changed = unflag(b.messages)",
    `${NORMALIZE_PARTS_CODE}\nfunction systemOn(b) {\n  if (!Array.isArray(b?.messages) || !b.messages.length) return false\n  let changed = normalizeParts(b.messages)\n  if (unflag(b.messages)) changed = true`,
  );
  // 3. 带工具请求剥离 DeepSeek 纯 DSML 闭合标签并转 502 cut-short 错误帧（plugins b8208b7b0）。
  source = replacePinned(
    source,
    "function unsaid(res) {",
    `${UNDSML_CODE}\nfunction unsaid(res) {`,
  );
  source = replacePinned(
    source,
    "            const told = native ? res : unsaid(await renamed(res, names))",
    "            const renamedRes = native ? res : await renamed(res, names)\n            const told = native ? res : unsaid(wbOffersTools(chat) ? await undsml(renamedRes, site) : renamedRes)",
  );
  // 4. 企业账号读取 console/enterprises/<id>/config/models 合并 custom:* 模型（有界读取 + 5s 超时，plugins e3131d5a6）。
  source = replacePinned(
    source,
    `  if (cli) {
    for (const d of models) {
      if (typeof d?.id === "string" && d.id.startsWith("custom:") && !seen.has(d.id)) add(d.id, d)
    }
  }`,
    `  if (cli) {
    for (const d of models) {
      if (typeof d?.id === "string" && d.id.startsWith("custom:") && !seen.has(d.id)) add(d.id, d)
    }
    if (typeof a?.enterpriseId === "string" && a.enterpriseId.trim()) {
      try {
        const headers = new Headers()
        sign(site, a, headers)
        headers.set("Accept", "application/json")
        const url = endpointOf(site, a) + "/console/enterprises/" + encodeURIComponent(a.enterpriseId.trim()) + "/config/models"
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) })
        if (res.ok && res.body) {
          const reader = res.body.getReader(), dec = new TextDecoder()
          let bytes = 0, raw = ""
          try {
            for (;;) {
              const part = await reader.read()
              if (part.done) break
              bytes += part.value.byteLength
              if (bytes > 2 * 1024 * 1024) { await reader.cancel(); raw = ""; break }
              raw += dec.decode(part.value, { stream: true })
            }
          } finally { reader.releaseLock() }
          if (raw) {
            const env = JSON.parse(raw)
            const list = !env?.code && Array.isArray(env?.data) ? env.data : []
            for (const d of list) {
              if (typeof d?.id === "string" && d.id.startsWith("custom:") && !seen.has(d.id)) add(d.id, d)
            }
          }
        } else {
          await res.body?.cancel().catch(() => {})
        }
      } catch {
        // 企业目录端点故障不影响套餐基础模型列表
      }
    }
  }`,
  );
  return source;
}
