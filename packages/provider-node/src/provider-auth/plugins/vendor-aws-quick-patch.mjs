import { replacePinned, replacePinnedRegion } from "./vendor-source-patch.mjs";

/** 社区包保留原字节；账号、派发、取消和内容完整性服从 LCode 的现有 owner。 */
export function patchAwsQuick(path, source) {
  if (!path.startsWith("aws-quick/")) return source;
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
  if (["ThrottlingException", "LimitExceededException"].includes(err?.code)) return 429
  if (err?.code === "UnauthorizedException") return 401
  if (err?.code === "AccessDeniedException") return 403
  if (err?.code === "ValidationException") return 400`,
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
      "  } catch (e) {\n    if (!(reuse && sessions)",
      "\n  // Remember where this conversation",
      "  } catch (e) { throw e }\n",
    );
    source = replacePinned(
      source,
      "  // Remember where this conversation stands",
      '  if (!state.text && !state.calls.length) throw new QuickWsError("Amazon Quick returned no text or client tool", { kind: "stream" })\n\n  // Remember where this conversation stands',
    );
    // 协议注记属于诊断，不能伪装成 assistant 正文进入历史记忆。
    source = replacePinned(source, "chunk({ content: `\\n\\n> ${o.text}` })", "continue");
    source = replacePinned(source, "tools.map((t) => t.name)", "tools");
    source = replacePinned(
      source,
      "  if (stats.truncated) yield",
      '  if (stats.truncated) throw Object.assign(new QuickWsError("Amazon Quick request exceeds its single-frame limit; reduce context or tool definitions before retrying. The 1M window applies to server thread history.", { kind: "input", code: "aws_quick_frame_limit" }), { status: 413 })\n  if (images.skipped || uploaded.failed) throw Object.assign(new QuickWsError("Amazon Quick frame or attachment exceeds the supported limit", { kind: "input" }), { status: 413 })\n  if (stats.truncated) yield',
    );
    // 不能让模型臆造的工具名进入本地执行；两个解析出口都使用本次工具集合。
    const call = "const id = newCallId()";
    if (source.split(call).length !== 3) throw new Error("Pinned Quick tool parsing changed");
    source = source.replaceAll(
      call,
      'if (!tools.some((t) => t.name === c.name)) throw new QuickWsError("Unknown client tool", { kind: "protocol" })\n      ' +
        call,
    );
    const cachedCall = "state.calls.push({ id, name: c.name })";
    if (source.split(cachedCall).length !== 3) throw new Error("Pinned Quick tool cache changed");
    // 上游只存工具名/id 后靠近似比较续接；严格前缀必须同时保存实际发送的参数。
    return source.replaceAll(
      cachedCall,
      "state.calls.push({ id, name: c.name, arguments: JSON.stringify(c.arguments ?? {}) })",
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
    source = replacePinned(
      source,
      "    this.waiters.set(threadId, waiter)",
      '    this.waiters.set(threadId, waiter)\n    const onAbort = () => waiter.fail(new QuickWsError("aborted", { kind: "abort" }))\n    signal?.addEventListener("abort", onAbort, { once: true })\n    if (signal?.aborted) onAbort()',
    );
    source = replacePinned(
      source,
      "      this.send({ type: 'user_message'",
      "      signal?.throwIfAborted()\n      this.send({ type: 'user_message'",
    );
    return replacePinned(
      source,
      "      if (this.waiters.get(threadId) === waiter)",
      '      signal?.removeEventListener("abort", onAbort)\n      if (this.waiters.get(threadId) === waiter)',
    );
  }
  return source;
}
