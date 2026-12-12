import { replacePinned } from "./vendor-source-patch.mjs";

/** 原 NativeSession 跨 HTTP 持有双向 Run；只投影原 owner，不解析响应或维护第二份工具状态。 */
export function patchCursorToolContinuation(path, source) {
  if (path === "cursor/index.mjs") {
    source = replacePinned(
      source,
      " StepScale, stepScale, nativeSessions,",
      " StepScale, stepScale, lcodeSetToolContinuationReporter, nativeSessions,",
    );
    source = replacePinned(
      source,
      "export async function CursorAuthPlugin(input) {",
      "export async function CursorAuthPlugin(input) {\n  lcodeSetToolContinuationReporter(input?.reportToolContinuation)",
    );
    source = source.replaceAll(
      "magpie_searches: searches",
      "server_tool_use: { web_search_requests: searches }",
    );
    // 搜索预算随此次 Run 传入；请求、权限应答及完成事件计量分别由各自的 owner 处理。
    source = replacePinned(
      source,
      "const search = chatSearches && chatRequestsSearch(chat)",
      "let remaining = chat.web_search_options?.max_uses ?? 8\n  const search = chatSearches && chatRequestsSearch(chat) && (() => Number.isSafeInteger(remaining) && remaining-- > 0)",
    );
    source = replacePinned(
      source,
      "search: search ? () => quiet.trace?.searchAsked() : null",
      "search: search ? (q) => { quiet.trace?.searchAsked(); if (q.args && !search()) q.args = false } : null",
    );
    source = replacePinned(
      source,
      "            if (q.field === 2 && !q.args)",
      "            search(q)\n            if (q.field === 2 && !q.args)",
    );
    source = replacePinned(source, "            search()\n", "");
    return replacePinned(
      source,
      "  const prepared = nativeSessions.prepare(tok, chat, convID, tools)",
      `  const prepared = nativeSessions.prepare(tok, chat, convID, tools, session)
  prepared.lcodeSessionScope = /^[0-9a-f]{64}$/.test(session) ? session : ""
  prepared.lcodeLeaseModel = chat.model`,
    );
  }
  if (path !== "cursor/native-session.mjs") return source;
  source = replacePinned(source, "this.search = !!search", "this.search = search");
  source = replacePinned(
    source,
    'if (!q) invalid("unsupported native interaction query", 502)',
    'if (!q) invalid("unsupported native interaction query", 502)\n              if (q.args && !this.search()) q.args = false',
  );
  // SDK 从原始 usage 读取标准服务端搜索计数，只计已完成事件。
  source = source.replaceAll(
    "magpie_searches: searches",
    "server_tool_use: { web_search_requests: searches }",
  );
  // 已完成的检查点也须绑定 Host 会话。相同账号在两个工作区提交相同历史时仍应隔离。
  source = replacePinned(
    source,
    "prepare(tok, chat, selector, tools) {",
    'prepare(tok, chat, selector, tools, sessionScope = "") {',
  );
  source = source.replaceAll(
    "keptControlsOf(chat, tools)",
    "keptControlsOf(chat, tools, sessionScope)",
  );
  source = replacePinned(
    source,
    "function keptControlsOf(chat, tools, sessionScope) {",
    'function keptControlsOf(chat, tools, sessionScope = "") {',
  );
  source = replacePinned(
    source,
    'return controlsOf(rest, "", tools)',
    "return controlsOf(rest, sessionScope, tools)",
  );
  source = replacePinned(
    source,
    "export class NativeSessionPool {",
    `let lcodeToolContinuationReporter
export function lcodeSetToolContinuationReporter(report) { lcodeToolContinuationReporter = report }
function lcodeReportToolContinuation(owner) {
  const scope = owner.lcodeSessionScope
  if (!/^[0-9a-f]{64}$/.test(scope || "") || !owner.lcodeLeaseModel) return
  const toolIds = [...owner.pool.handles].filter(([, entry]) => {
    const run = entry.owner
    return run.lcodeSessionScope === scope && run.lcodeLeaseModel === owner.lcodeLeaseModel &&
      !run.error && !run.transportClosed && run.state === "awaiting-results" &&
      entry.batch === run.segment
  }).flatMap(([id, entry]) => entry.batch.calls.some(call => call.id === id && !call.submitted) ? [id] : [])
  lcodeToolContinuationReporter?.({ sessionScope: scope, model: owner.lcodeLeaseModel, toolIds })
}

export class NativeSessionPool {`,
  );
  // 已交付的用量是最终结算的扣除事实。同一 ID 的重发不能覆盖它，也不属于当前步骤。
  source = replacePinned(
    source,
    "  modelCallCompleted(fields) {\n    const id = str(fields, 1)",
    "  modelCallCompleted(fields) {\n    const id = str(fields, 1)\n    if (id && this.stepUsages.get(id)?.billed) return",
  );
  // 缺少本步计量字段时，按未结算余额估计该字段。否则估计值可能吞掉已结算的前序用量。
  source = replacePinned(
    source,
    "    let earlier = null\n    if (this.steps > 1) {",
    `    let earlier = null
    if (this.steps > 1) {
      if (this.billedSteps) {
        const billed = this.billed()
        for (const [key, fromTurn, ownMeasured] of [
          ["input", turnInput, last?.measuredInput],
          ["cacheRead", turnInput, last?.measuredInput],
          ["cacheWrite", turnInput, last?.measuredInput],
          ["output", turnOutput, last?.measuredOutput],
          ["reasoning", this.usageFields?.some(f => f.num === 5), last?.hasReasoning],
        ]) {
          if (fromTurn && !ownMeasured) u[key] = Math.max(0, u[key] - billed[key])
        }
      }`,
  );
  source = replacePinned(
    source,
    "        const fromTurn = { input: turnInput, cacheRead: turnInput, cacheWrite: turnInput, output: turnOutput }\n        const summed = last && (last.measuredInput || last.measuredOutput)\n        for (const k of Object.keys(earlier)) if (!summed || fromTurn[k]) earlier[k] = Math.max(0, earlier[k] - billed[k])",
    "        const needsDeduction = { input: turnInput && last?.measuredInput, cacheRead: turnInput && last?.measuredInput, cacheWrite: turnInput && last?.measuredInput, output: turnOutput && last?.measuredOutput }\n        for (const k of Object.keys(earlier)) if (needsDeduction[k]) earlier[k] = Math.max(0, earlier[k] - billed[k])",
  );
  for (const [before, after] of [
    [
      "    owner.lastStepUsage = null\n  }\n  dropAll()",
      "    owner.lastStepUsage = null\n    lcodeReportToolContinuation(owner)\n  }\n  dropAll()",
    ],
    [
      "    this.transportClosed = true\n    clearInterval(this.runHeartbeat)",
      "    this.transportClosed = true\n    lcodeReportToolContinuation(this)\n    clearInterval(this.runHeartbeat)",
    ],
    [
      '    this.state = "submitting"\n    // a step owed',
      '    this.state = "submitting"\n    lcodeReportToolContinuation(this)\n    // a step owed',
    ],
    [
      "    for (const c of segment.calls) this.pool.handles.set(c.id, { owner: this, batch: segment })\n    // The step's own count",
      // 0.2.50 会有界等待用量帧，工具归属仍在句柄登记时发布。
      "    for (const c of segment.calls) this.pool.handles.set(c.id, { owner: this, batch: segment })\n    lcodeReportToolContinuation(this)\n    // The step's own count",
    ],
  ]) {
    source = replacePinned(source, before, after);
  }
  return source;
}
