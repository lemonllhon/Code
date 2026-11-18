import { replacePinned } from "./vendor-source-patch.mjs";

/** 原 NativeSession 跨 HTTP 持有双向 Run；只投影原 owner，不解析响应或维护第二份工具状态。 */
export function patchCursorToolContinuation(path, source) {
  if (path === "cursor/index.mjs") {
    source = replacePinned(
      source,
      "import { NATIVE_LIMITS, nativeSessions,",
      "import { lcodeSetToolContinuationReporter, NATIVE_LIMITS, nativeSessions,",
    );
    source = replacePinned(
      source,
      "export async function CursorAuthPlugin(input) {",
      "export async function CursorAuthPlugin(input) {\n  lcodeSetToolContinuationReporter(input?.reportToolContinuation)",
    );
    return replacePinned(
      source,
      "  const prepared = nativeSessions.prepare(tok, chat, convID, tools)",
      `  const prepared = nativeSessions.prepare(tok, chat, convID, tools)
  prepared.lcodeSessionScope = /^[0-9a-f]{64}$/.test(session) ? session : ""
  prepared.lcodeLeaseModel = chat.model`,
    );
  }
  if (path !== "cursor/native-session.mjs") return source;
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
  for (const [before, after] of [
    [
      "    owner.lastStepUsage = null\n  }\n  async clear()",
      "    owner.lastStepUsage = null\n    lcodeReportToolContinuation(owner)\n  }\n  async clear()",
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
      "    for (const c of segment.calls) this.pool.handles.set(c.id, { owner: this, batch: segment })\n    segment.finish",
      "    for (const c of segment.calls) this.pool.handles.set(c.id, { owner: this, batch: segment })\n    lcodeReportToolContinuation(this)\n    segment.finish",
    ],
  ]) {
    source = replacePinned(source, before, after);
  }
  return source;
}
