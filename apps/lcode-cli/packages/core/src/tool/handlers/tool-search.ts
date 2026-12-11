import {
  TOOL_SEARCH_NAME,
  ToolSearchInputSchema,
  ToolSearchInputJsonSchema,
  ToolSearchOutputSchema,
  ToolSearchOutputJsonSchema,
} from "@lcode/contracts";
import type { ToolEntry } from "../types.js";

const SEARCH_TIMEOUT_MS = 5_000;
const SEARCH_MAX_BYTES = 8_192;
export const toolSearchToolEntry: ToolEntry = {
  capability: "Discover task-specific tools without executing them",
  metadata: {
    name: TOOL_SEARCH_NAME,
    description:
      "Proactively discover tools needed for the task. Search MCP tools by tool/server name or capability description (mcp lists bounded matches), or a group: workflow/工作流 (create, inspect, resume, answer questions, saved workflows/models); automation/定时任务; prompt-config/提示词配置 (ManagePromptConfig); collaboration/协作 (TaskOutput, TaskStop, SendMessage — background task & subagent controls); planning/计划; web/网页 (fetch URLs); video/视频; repl (JavaScript, calculations, browser). Matched MCP tools or built-in groups become callable in the NEXT model request after this result commits. Do not call a discovered tool in this same response; use its original name and full schema next. Discovery does not authorize or execute tools. When multiple capabilities or MCP tools are needed, batch their ToolSearch queries together (or pass a higher limit up to 8) in one response rather than discovering them one by one.",
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    sideEffectScope: "session",
    riskLevel: "low",
    needsApproval: false,
    timeoutMs: SEARCH_TIMEOUT_MS,
    maxOutputBytes: SEARCH_MAX_BYTES,
  },
  inputSchema: ToolSearchInputJsonSchema,
  outputSchema: ToolSearchOutputJsonSchema,
  runtimeInputSchema: ToolSearchInputSchema,
  runtimeOutputSchema: ToolSearchOutputSchema,
  handler: async (input, context) => {
    context.abortSignal?.throwIfAborted();
    if (!context.capabilityDiscovery)
      throw new Error("Capability discovery is unavailable in this request.");
    const result = context.capabilityDiscovery.search(ToolSearchInputSchema.parse(input));
    context.recordCapabilityDiscovery?.(result.hint);
    return result.output;
  },
  permission: {
    permission: "toolSearch",
    reason: "Discover registered tools for the next request",
    riskLevel: "low",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: SEARCH_MAX_BYTES,
    maxModelBytes: SEARCH_MAX_BYTES,
    strategy: "truncate",
    preview: { maxBytes: SEARCH_MAX_BYTES, direction: "head" },
  },
  timeout: { defaultMs: SEARCH_TIMEOUT_MS, maxMs: SEARCH_TIMEOUT_MS, allowCallOverride: false },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "Capability search cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "none",
    recordOutput: "summary",
  },
};
