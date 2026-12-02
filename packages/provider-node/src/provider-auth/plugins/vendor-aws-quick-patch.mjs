import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

/** 社区包保留原字节；账号、派发、取消和内容完整性服从 LCode 的现有 owner。 */
export function patchAwsQuick(path, source) {
  if (!path.startsWith("aws-quick/")) return source;
  if (path === "aws-quick/lib/tools.mjs") {
    // 结束标签也可能是文件正文；跨分片保留 JSON 字符串和转义状态，只在字符串外认边界。
    source = replacePinned(source, "const CLOSE_RE = /<\\/tool_call>/g\n", "");
    source = replacePinned(
      source,
      "  let blockJson = ''",
      "  let blockJson = ''\n  let inString = false\n  let escaped = false",
    );
    source = replacePinned(
      source,
      "        inBlock = true\n        blockJson = ''",
      "        inBlock = true\n        blockJson = ''\n        inString = false\n        escaped = false",
    );
    return replacePinnedRegion(
      source,
      "      CLOSE_RE.lastIndex = 0",
      "      const call = parseCall(blockJson)",
      String.raw`      let offset = 0
      for (; offset < buf.length; offset++) {
        const char = buf[offset]
        if (inString) {
          if (escaped) escaped = false
          else if (char === '\\') escaped = true
          else if (char === '"') inString = false
        } else if (char === '<' && (buf.startsWith(CLOSE_TAG, offset) ||
          (offset + CLOSE_TAG.length > buf.length && CLOSE_TAG.startsWith(buf.slice(offset))))) {
          break
        } else if (char === '"') {
          inString = true
        }
      }
      blockJson += buf.slice(0, offset)
      buf = buf.slice(offset)
      if (!buf.startsWith(CLOSE_TAG)) break
      buf = buf.slice(CLOSE_TAG.length)
      inBlock = false
`,
    );
  }
  if (path === "aws-quick/lib/wincred.mjs") {
    // PowerShell 5.1 多账号会包装在 value 里。统一边界后仍逐条检查凭据结构。
    source = replacePinned(
      source,
      "  const text = out.trim()",
      "  cache = parseCredentialsOutput(out)\n  return cache\n}\n\nexport function parseCredentialsOutput(out) {\n  const text = out.trim()",
    );
    return replacePinnedRegion(
      source,
      "  if (!text || text === '[]')",
      "\n}\n",
      `  if (!text || text === '[]') return []
  let parsed
  try { parsed = JSON.parse(text) } catch { return [] }
  if (parsed && !Array.isArray(parsed) && Array.isArray(parsed.value)) parsed = parsed.value
  return (Array.isArray(parsed) ? parsed : [parsed])
    .filter(c => c && typeof c.target === 'string' && c.target && c.data?.refresh_token)`,
    );
  }
  if (path === "aws-quick/lib/translate.mjs") {
    // 上游先按块裁剪，再由 LCode 拒绝 truncated，会误拒绝明明能装进帧的完整内容；只用最终帧预算。
    for (const original of [
      "const USER_TURN_CAP = 20 * 1024",
      "const TOOL_RESULT_CAP = 16 * 1024",
      "const STALE_TOOL_CAP = 2 * 1024",
    ])
      source = replacePinned(source, original, original.split(" = ")[0] + " = UPSTREAM_TEXT_LIMIT");
    return source;
  }
  if (path === "aws-quick/lib/oauth.mjs") {
    source = replacePinnedRegion(
      source,
      "export function rememberDiscovery(",
      "/**\n * One-shot read",
      "export function rememberDiscovery() {}\n\n",
    );
    return replacePinned(source, "${text.slice(0, 300)}", "[response omitted]");
  }
  if (path === "aws-quick/lib/handler.mjs") {
    // 固定 32 KiB 系统/工具软预算会先裁剪再误报；保留完整输入，统一让实际 JSON 帧预算决策。
    source = replacePinned(
      source,
      "const SYSTEM_PROMPT_CAP = 32 * 1024",
      "const SYSTEM_PROMPT_CAP = UPSTREAM_TEXT_LIMIT",
    );
    source = replacePinnedRegion(
      source,
      "  const fitPreamble = () => {",
      "  // A reused thread",
      "  const fitPreamble = () => buildToolPreamble(tools, body.tool_choice)\n",
    );
    // 提前发 headers 后，next 的结果仍属于同一个消费口；不能在 Promise 完成回调里清空而丢首 chunk。
    source = replacePinnedRegion(
      source,
      "  const pull = () => {",
      "\n  try {\n    for (;;) {",
      "  const pull = () => (pendingNext ??= it.next())\n",
    );
    const consumed = "      if (r.done)";
    if (source.split(consumed).length !== 3)
      throw new Error("Pinned Quick stream consumers changed");
    source = source.replaceAll(consumed, "      pendingNext = null\n" + consumed);
    // 数字 code 丢失了单帧上限事实；1M 线程上下文不能当作首帧容量，明确告知原 Runner 结束重试。
    source = replacePinned(
      source,
      "function errorResponse(status, message, type = 'api_error') {",
      "function errorResponse(status, message, type = 'api_error', code = status) {",
    );
    source = replacePinned(
      source,
      "{ error: { message, type, code: status } }",
      "{ error: { message, type, code } }",
    );
    const renderError = "errorResponse(httpStatus(e), e?.message ?? String(e), errorType(e))";
    if (source.split(renderError).length !== 5) throw new Error("Pinned Quick error exits changed");
    source = source.replaceAll(
      renderError,
      "errorResponse(httpStatus(e), e?.message ?? String(e), e?.code === 'aws_quick_frame_limit' ? 'invalid_request_error' : errorType(e), e?.code ?? httpStatus(e))",
    );
    source = replacePinned(
      source,
      "...(cached ? { prompt_tokens_details: { cached_tokens: cached } } : {})",
      "...((cached || written) ? { prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: written } } : {})",
    );
    source = replacePinned(
      source,
      "if (u.prompt_tokens_details?.cached_tokens)",
      "if (u.prompt_tokens_details)",
    );
    source = replacePinned(
      source,
      "acc.prompt_tokens_details = { cached_tokens: u.prompt_tokens_details.cached_tokens }",
      "acc.prompt_tokens_details = { ...u.prompt_tokens_details }",
    );
    source = replacePinned(
      source,
      "function httpStatus(err) {",
      `function httpStatus(err) {
  if (err?.kind === "quota") return 429
  if (err?.code === "CHAT_MESSAGE_LENGTH_EXCEEDED") return 400
  if (["ThrottlingException", "LimitExceededException"].includes(err?.code)) return 429
  if (err?.code === "UnauthorizedException") return 401
  if (err?.code === "AccessDeniedException") return 403
  if (err?.code === "ValidationException") return 400`,
    );
    // 只认结构化耗尽事实，用户或模型正文提到额度时不改变账号路由。
    source = replacePinned(
      source,
      "        const detail = p.message",
      `        if (['error_type', 'errorType', 'failure_type', 'failureType', 'code', 'reason', 'error', 'type']
          .some(key => p[key] === 'usage_limit' || evt[key] === 'usage_limit'))
          throw new QuickWsError('Amazon Quick usage limit reached', { kind: 'quota', code: 'usage_limit' })
        const detail = p.message`,
    );
    source = replacePinned(
      source,
      "type: errorType(e), code: httpStatus(e) }",
      "type: errorType(e), status: httpStatus(e), code: e?.code ?? httpStatus(e) }",
    );
    // 控制面通知可能持续发送，但与用户回合的实质进度无关。
    source = replacePinnedRegion(
      source,
      "  const progressEvent = (evt) => {",
      "  // Quick's own stop message",
      `  const progressEvent = (evt) => ['message_start', 'text_delta', 'thinking_delta',
    'tool_start', 'tool_arguments', 'tool_progress', 'tool_result', 'turn_usage', 'message_complete'].includes(evt?.type)
`,
    );
    source = replacePinned(
      source,
      "{ kind: 'stream' })",
      "{ kind: 'stream', code: evt.code || p.code })",
    );
    source = replacePinnedRegion(
      source,
      "  let fuzzy\n",
      "  // A tool preamble",
      "  const reuse = cont\n",
    );
    source = replacePinnedRegion(
      source,
      "  } catch (e) {\n    const term = turnTermination(e, threadId)",
      "\n  // Remember where this conversation",
      "  } catch (e) { throw turnTermination(e, threadId) || e } finally {\n    if (watchdogTimer) clearTimeout(watchdogTimer)\n    signal?.removeEventListener?.('abort', linkRequestAbort)\n  }\n",
    );
    source = replacePinned(
      source,
      "  // Remember where this conversation stands",
      '  if (!state.text && !state.calls.length) throw new QuickWsError("Amazon Quick returned no text or client tool", { kind: "stream" })\n\n  // Remember where this conversation stands',
    );
    // 协议注记属于诊断，不能伪装成 assistant 正文进入历史记忆。
    source = replacePinned(source, "chunk({ content: `\\n\\n> ${o.text}` })", "continue");
    source = replacePinned(source, "systemText, tools.map((t) => t.name))", "systemText, tools)");
    // 原生调用同样只能精确匹配声明；不能把大小写近似名称提升成本地工具权限。
    source = replacePinned(
      source,
      "return clientToolLower.get(name.toLowerCase()) ?? null",
      "return null",
    );
    // 一个并行调用的结果可能先于同批另一组参数到达，等已声明的同批调用到齐再结束。
    source = replacePinned(
      source,
      "    const salvagedIds = new Set()",
      "    const salvagedIds = new Set()\n    const pendingNative = new Set()",
    );
    source = replacePinned(
      source,
      "      } else if (t === 'tool_start' && showQuickTools",
      "      } else if (t === 'tool_start' && typeof p.tool_id === 'string' && p.tool_id && canonClientTool(p.tool_name)) {\n        if (!salvagedIds.has(p.tool_id)) pendingNative.add(p.tool_id)\n      } else if (t === 'tool_start' && showQuickTools",
    );
    source = replacePinned(
      source,
      "          if (p.tool_id) salvagedIds.add(p.tool_id)",
      "          if (p.tool_id) {\n            pendingNative.delete(p.tool_id)\n            salvagedIds.add(p.tool_id)\n          }",
    );
    source = replacePinned(
      source,
      "      } else if (t === 'tool_result' && salvagedIds.has(p.tool_id)) {",
      "      } else if (t === 'tool_result' && salvagedIds.has(p.tool_id)) {\n        if (pendingNative.size) continue",
    );
    source = replacePinned(
      source,
      "  if (stats.truncated) yield",
      '  if (stats.truncated) throw Object.assign(new QuickWsError("Amazon Quick request exceeds its single-frame limit; reduce context or tool definitions before retrying. The 1M window applies to server thread history.", { kind: "input", code: "aws_quick_frame_limit" }), { status: 413 })\n  if (images.skipped || uploaded.failed) throw Object.assign(new QuickWsError("Amazon Quick frame or attachment exceeds the supported limit", { kind: "input" }), { status: 413 })\n  if (stats.truncated) yield',
    );
    // JSON 中的控制字符会膨胀为六字节转义；实际帧也必须在派发前检查，不能只按 text 的 UTF-8 大小。
    source = replacePinned(
      source,
      "  if (stats.truncated) throw",
      "  if (byteLen(JSON.stringify({ type: 'user_message', payload: { thread_id: threadId, ...payload } })) > UPSTREAM_TEXT_LIMIT) stats.truncated = true\n  if (stats.truncated) throw",
    );
    // 不能让模型臆造的工具名进入本地执行；两个解析出口都使用本次工具集合。
    const parsed = "state.calls.push({ id, name: c.name })";
    if (source.split(parsed).length !== 3) throw new Error("Pinned Quick tool parsing changed");
    source = source.replaceAll(
      parsed,
      'if (!tools.some((t) => t.name === c.name)) throw new QuickWsError("Unknown client tool", { kind: "protocol" })\n      ' +
        parsed,
    );
    const cachedCall = "state.calls.push({ id, name: c.name })";
    if (source.split(cachedCall).length !== 3) throw new Error("Pinned Quick tool cache changed");
    // 上游只存工具名/id 后靠近似比较续接；严格前缀必须同时保存实际发送的参数。
    source = source.replaceAll(
      cachedCall,
      "state.calls.push({ id, name: c.name, arguments: JSON.stringify(c.arguments ?? {}) })",
    );
    return replacePinned(
      source,
      "state.calls.push({ id, name: canon })",
      "state.calls.push({ id, name: canon, arguments: JSON.stringify(p.arguments) })",
    );
  }
  if (path === "aws-quick/lib/sessions.mjs") {
    source = replacePinnedRegion(
      source,
      "export function canonMessage(m) {",
      "/** Assistant message",
      `export function canonMessage(m) {
  const content = Array.isArray(m?.content) && m.content.every(p => p?.type === "text") ? textOf(m.content) : m?.content;
  return JSON.stringify({ role: m?.role, content: content ?? "", tool_call_id: m?.tool_call_id, name: m?.name,
    tool_calls: m?.tool_calls?.map(c => ({ id:c.id, name:c.function?.name, arguments:c.function?.arguments })) });
}

`,
    );
    return replacePinned(source, "sha(norm(systemText))", "sha(String(systemText ?? ''))");
  }
  if (path === "aws-quick/lib/quickws.mjs") {
    // 上游状态帧可以把 thread_id 放在 payload。孤立线程不能混入本轮。
    source = replacePinned(
      source,
      "const tid = evt.thread_id || ''",
      "const tid = evt.thread_id || evt.payload?.thread_id || ''",
    );
    source = replacePinned(
      source,
      "const ws = new WebSocket(url)",
      "const ws = await globalThis.__lcodeAwsQuickWebSocket(url)",
    );
    source = replacePinned(
      source,
      "      ws.onclose = (e) => {",
      '      ws.onclose = (e) => {\n        this._stopPing()\n        this._connectFail?.(new QuickWsError("socket closed during handshake", { kind: "ws" }))',
    );
    source = replacePinned(
      source,
      "    this.ws.send(wrapEvent(JSON.stringify(obj)))",
      '    if (obj.type === "user_message") globalThis.__lcodeAwsQuickClaim()\n    this.ws.send(wrapEvent(JSON.stringify(obj)))',
    );
    source = replacePinned(
      source,
      "setTimeout(() => done(resolve), 8000)",
      'setTimeout(() => done(reject, new QuickWsError("Amazon Quick handshake timed out", { kind: "timeout" })), 8000)',
    );
    // 0.1.7 已负责 abort listener；删除本地重复 listener，只补已取消时零派发。
    source = replacePinned(
      source,
      "      this.send({ type: 'user_message'",
      "      signal?.throwIfAborted()\n      this.send({ type: 'user_message'",
    );
    return source;
  }
  return source;
}
