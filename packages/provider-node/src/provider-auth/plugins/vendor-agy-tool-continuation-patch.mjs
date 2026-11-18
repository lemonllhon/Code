import { replacePinned } from "./vendor-source-patch.mjs";

/** HTTP 工具 EOF 后 ACP 仍等待 MCP；租约只能从原 toolCalls owner 派生。 */
export function patchAgyToolContinuation(source) {
  source = replacePinned(
    source,
    "const toolCalls = new Map()",
    `const toolCalls = new Map()
function lcodeReportToolContinuation(proc) {
  const scope = /^([0-9a-f]{64})\\n$/.exec(proc?.sessionScope || "")
  if (!scope || !proc.lcodeLeaseModel) return
  const toolIds = [...toolCalls.values()].filter(entry =>
    entry.proc.sessionScope === proc.sessionScope && entry.proc.lcodeLeaseModel === proc.lcodeLeaseModel &&
    !entry.proc.dead && !entry.turn.finalized && !entry.turn.cancelRequested &&
    entry.call.lcodeClientEmitted && !entry.call.result && (!entry.call.mcpResponded || entry.call.deferred)
  ).map(entry => entry.call.id)
  globalThis.__lcodeAgyToolContinuation?.({ sessionScope: scope[1], model: proc.lcodeLeaseModel, toolIds })
}`,
  );
  for (const [original, replacement] of [
    [
      "      const emitToolUse = (call) => {\n        closeBlock()",
      "      const emitToolUse = (call) => {\n        call.lcodeClientEmitted = true\n        lcodeReportToolContinuation(proc)\n        closeBlock()",
    ],
    [
      "    turn.cancelRequested = true\n    turn.detach()",
      "    turn.cancelRequested = true\n    lcodeReportToolContinuation(this)\n    turn.detach()",
    ],
    [
      "    turn.finalized = true\n    turn.notifyAcpTools()",
      "    turn.finalized = true\n    lcodeReportToolContinuation(this)\n    turn.notifyAcpTools()",
    ],
    [
      "    this.dead = true\n    this.deadError = error",
      "    this.dead = true\n    lcodeReportToolContinuation(this)\n    this.deadError = error",
    ],
    [
      "    turn.arm()\n    this.lastUsed = Date.now()\n  }\n\n  #respondMcp",
      "    lcodeReportToolContinuation(this)\n    turn.arm()\n    this.lastUsed = Date.now()\n  }\n\n  #respondMcp",
    ],
    [
      "              const begin = (proc, history) => beginTurn(proc, history, body, callerWorkDir, model, selection, answeredIds)",
      "              const begin = (proc, history) => {\n                proc.lcodeLeaseModel = rawModel\n                return beginTurn(proc, history, body, callerWorkDir, model, selection, answeredIds)\n              }",
    ],
  ])
    source = replacePinned(source, original, replacement);
  return source;
}
