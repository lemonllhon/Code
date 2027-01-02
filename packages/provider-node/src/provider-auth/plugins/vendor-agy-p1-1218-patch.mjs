import { replacePinned } from "./vendor-source-patch.mjs";

/**
 * R10: agy-cli 0.1.95 P1 行为级适配（保留 0.1.95 pin）：
 * 1) Gemini 4 Neon 512K 上下文窗口（plugins f5bf1a17 / #2359）；
 * 2) 空目录降级会话 set_model 报 Unknown model ID 时返回可重试 502（plugins a7bd0e03 / #2511）；
 * 3) 客户端折叠超半窗（foldOverfull）或连续两轮折叠循环（foldLooping）时禁止复用旧会话（plugins c0add3ff / 8794d5ce / #2490/#2516）。
 */
export function patchAgyP1(source) {
  // 1) Gemini 4 Neon 512K 上下文窗口。
  source = replacePinned(
    source,
    "  if (/^gemini-4-carbon$/i.test(family)) return { context: 1048576, output: 262144 }",
    `  if (/^gemini-4-carbon$/i.test(family)) return { context: 1048576, output: 262144 }
  if (/^gemini-4-neon$/i.test(family)) return { context: 524288, output: 65536 }`,
  );

  // 2) 空目录降级会话判定与可重试 502。
  source = replacePinned(
    source,
    "class BusyError extends Error {",
    `function isCatalogDegraded(session, configOptions, offeredHere) {
  if (Array.isArray(offeredHere) && offeredHere.length > 0) return false
  if (!session?.models?.currentModelId) return true
  if (Array.isArray(session?.configOptions)) {
    const config = configSelect(configOptions, "model")
    if (!config || selectValues(config.options).length === 0) return true
  }
  if (Array.isArray(session?.models?.availableModels) && session.models.availableModels.length === 0) return true
  return false
}
function isUnknownModelError(error) {
  return /\\bunknown model id\\b/i.test(String(error?.acpError?.message ?? error?.message ?? ""))
}
function degradedSessionError(model) {
  const error = new Error(
    \`agy bridge: agy opened this session without a model catalog, so \${model} was not selected; the session was closed, send the request again\`,
  )
  error.statusCode = 502
  error.httpStatus = 502
  error.code = "degraded_session"
  return error
}
class BusyError extends Error {`,
  );
  source = replacePinned(
    source,
    `    this.configOptions = []
    this.configMethodUnsupported = false`,
    `    this.configOptions = []
    this.offeredHere = null
    this.catalogDegraded = false
    this.toldWindow = undefined
    this.turnSeq = 0
    this.foldReusedAtTurn = null
    this.configMethodUnsupported = false`,
  );
  source = replacePinned(
    source,
    `    this.configOptions = Array.isArray(session?.configOptions) ? session.configOptions : []
    inAccount(this.home, () => noteOfferedModels(this.configOptions, session?.models))`,
    `    this.configOptions = Array.isArray(session?.configOptions) ? session.configOptions : []
    this.offeredHere = offeredModelsOf(this.configOptions, session?.models).map((model) => model.id)
    this.catalogDegraded = isCatalogDegraded(session, this.configOptions, this.offeredHere)
    inAccount(this.home, () => noteOfferedModels(this.configOptions, session?.models))`,
  );
  source = replacePinned(
    source,
    `      const refused = await refusalNow(this.agyPath).catch(() => "")
      if (refused) throw refusedError(refused)
      const wrapped = new Error(\`agy bridge: model \${model} is unavailable to this agy account: \${error.message}\`)`,
    `      const refused = await refusalNow(this.agyPath).catch(() => "")
      if (refused) throw refusedError(refused)
      if (this.catalogDegraded && !this.configMethodUnsupported && isUnknownModelError(error)) {
        throw degradedSessionError(model)
      }
      const wrapped = new Error(\`agy bridge: model \${model} is unavailable to this agy account: \${error.message}\`)`,
  );
  source = replacePinned(
    source,
    `    if (params.update?.sessionUpdate === "config_option_update" && Array.isArray(params.update.configOptions)) {
      this.configOptions = params.update.configOptions
      this.currentSelectionKey = null`,
    `    if (params.update?.sessionUpdate === "config_option_update" && Array.isArray(params.update.configOptions)) {
      this.configOptions = params.update.configOptions
      const updated = offeredModelsOf(this.configOptions, undefined).map((model) => model.id)
      if (updated.length) {
        this.offeredHere = updated
        this.catalogDegraded = false
      }
      this.currentSelectionKey = null`,
  );

  // 空目录是在 prompt 派发前发现的；只重建无待续接结果的新会话，不更换请求模型。
  source = replacePinned(
    source,
    "async function takeSpare(agyPath, workDir) {",
    `async function startSelectedProc(proc, start, createCold, eligible) {
  try {
    await start()
    return proc
  } catch (error) {
    await proc.stop()
    if (!eligible || error?.code !== "degraded_session") throw error
  }
  const cold = createCold()
  try {
    await cold.start()
    return cold
  } catch (error) {
    await cold.stop()
    throw error
  }
}
async function takeSpare(agyPath, workDir) {`,
  );
  source = replacePinned(
    source,
    `  const proc = spare ?? new Proc(agyPath, key, { ...opts, resume })
  try {
    if (spare) await spare.adopt(key, { ...opts, resume })
    else await proc.start()
  } catch (error) {
    await proc.stop().catch(() => {})
    throw error
  }`,
    `  const initial = spare ?? new Proc(agyPath, key, { ...opts, resume })
  const proc = await startSelectedProc(initial,
    () => spare ? spare.adopt(key, { ...opts, resume }) : initial.start(),
    () => new Proc(agyPath, key, { ...opts, resume: null }),
    !resume && !opts.hasToolResults)`,
  );

  // 3) 折叠循环（foldOverfull / foldLooping）护栏：仅阻止减消息折叠复用超半窗或背靠背循环会话，保留原位清理 tool_result。
  source = replacePinned(
    source,
    `    this.emittedOutputTokens = tokenCount(this.emittedOutputTokens + usage.output_tokens)
    if (!final) this.toolResponseCount++
    const total = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens`,
    `    if (final) this.proc.turnSeq++
    this.emittedOutputTokens = tokenCount(this.emittedOutputTokens + usage.output_tokens)
    if (!final) this.toolResponseCount++
    const total = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
    if (total > 0) this.proc.toldWindow = final ? total : Math.max(tokenCount(this.proc.toldWindow), total)`,
  );
  source = replacePinned(
    source,
    "  matchesHistory(messages) {",
    `  foldOverfull() {
    const window = tokenCount(this.toldWindow)
    const limits = [this.model, this.selection?.model]
      .map((id) => (id ? modelLimits(String(id)) : undefined))
      .find(Boolean)
    if (!window || !limits) return null
    const limit = Math.floor((limits.context - limits.output) / 2)
    return window > limit ? { window, limit } : null
  }
  foldLooping() {
    return this.foldReusedAtTurn !== null && this.turnSeq - this.foldReusedAtTurn <= 1
  }
  matchesHistory(messages) {`,
  );
  source = replacePinned(
    source,
    "  if (compact.length < prior.length) return true",
    '  if (compact.length < prior.length) return "reduced"',
  );
  // 4) 连字符长标签边界修正（plugins 6750c53be / #2463）：
  // 根因：NOTICE_TAG_NAMES 含 channel，正则末尾的 \b 会在连字符处断开，把 <channel-notification> 等标签误判为未闭合通知导致 400，
  // 且 <task-notification\b 会放过 <task-notification-summary> 使其被误当作用户插入重放。
  // 修复依据：改用 (?=\s|\/?>|$) 仅匹配完整标签名。
  source = replacePinned(
    source,
    "`^(?:<(?:${NOTICE_TAG_NAMES}|task-notification|system-reminder)\\\\b|\\\\[(?:SYSTEM NOTIFICATION|MESSAGE FROM NON-USER SOURCE) - NOT USER INPUT\\\\])`",
    "`^(?:<(?:${NOTICE_TAG_NAMES}|task-notification|system-reminder)(?=\\\\s|\\\\/?>|$)|\\\\[(?:SYSTEM NOTIFICATION|MESSAGE FROM NON-USER SOURCE) - NOT USER INPUT\\\\])`",
  );
  source = replacePinned(
    source,
    "`<\\\\/?(?:${NOTICE_TAG_NAMES}|task-notification|system-reminder)\\\\b`",
    "`<\\\\/?(?:${NOTICE_TAG_NAMES}|task-notification|system-reminder)(?=\\\\s|\\\\/?>|$)`",
  );
  source = replacePinned(
    source,
    "if (nonUserSourceNotice.test(trimmed) && !/<task-notification\\b/.test(trimmed)) {",
    "if (nonUserSourceNotice.test(trimmed) && !/<task-notification(?=\\s|\\/?>|$)/.test(trimmed)) {",
  );

  return replacePinned(
    source,
    "if (!sameBeforePendingCall(this.expectedMessages.slice(0, expectedSplit), history.slice(0, split))) return false",
    `const beforeMatch = sameBeforePendingCall(this.expectedMessages.slice(0, expectedSplit), history.slice(0, split))
    if (!beforeMatch) return false
    if (beforeMatch === "reduced") {
      if (this.foldOverfull() || this.foldLooping()) return false
      this.foldReusedAtTurn = this.turnSeq
    }`,
  );
}
