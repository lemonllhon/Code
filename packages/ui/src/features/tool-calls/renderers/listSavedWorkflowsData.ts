import { readToolResultDisplay } from "@/features/tool-calls/core/toolResultDisplay.js";
import type { ToolCallBlockRenderContext } from "@/features/tool-calls/core/shared.js";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface SavedWorkflowEntry {
  name: string;
  description: string | undefined;
  whenToUse: string | undefined;
  scope: string | undefined;
  path: string | undefined;
  argNames: string[];
}

export interface BuiltinWorkflowTemplateEntry {
  name: string;
  description: string | undefined;
  whenToUse: string | undefined;
  pluginName: string | undefined;
  path: string | undefined;
  argNames: string[];
}

export interface InvalidSavedWorkflowEntry {
  path: string;
  reason: string | undefined;
}

export interface ListSavedWorkflowsResult {
  workflows: SavedWorkflowEntry[];
  templates: BuiltinWorkflowTemplateEntry[];
  invalid: InvalidSavedWorkflowEntry[];
  truncated: boolean;
}

function parseJsonCandidate(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function readResultRecord(value: unknown): ListSavedWorkflowsResult | null {
  const normalized = parseJsonCandidate(value);
  if (!isPlainRecord(normalized) || !Array.isArray(normalized.workflows)) {
    return null;
  }

  const workflows: SavedWorkflowEntry[] = [];
  for (const entry of normalized.workflows) {
    // 非法 legacy 条目不能被静默滤成零条，否则解析失败会冒充“没有模板”。
    if (!isPlainRecord(entry)) return null;
    const name = readTrimmedString(entry.name);
    if (name === undefined) return null;
    workflows.push({
      name,
      description: readTrimmedString(entry.description),
      whenToUse: readTrimmedString(entry.whenToUse),
      scope: readTrimmedString(entry.scope),
      path: readTrimmedString(entry.path),
      argNames: isPlainRecord(entry.args) ? Object.keys(entry.args) : [],
    });
  }

  const templates: BuiltinWorkflowTemplateEntry[] = [];
  if (normalized.templates !== undefined) {
    if (!Array.isArray(normalized.templates)) return null;
    for (const entry of normalized.templates) {
      if (!isPlainRecord(entry)) return null;
      const name = readTrimmedString(entry.name);
      if (name === undefined || entry.source !== "plugin") return null;
      templates.push({
        name,
        description: readTrimmedString(entry.description),
        whenToUse: readTrimmedString(entry.whenToUse),
        pluginName: readTrimmedString(entry.pluginName),
        path: readTrimmedString(entry.path),
        argNames: isPlainRecord(entry.args) ? Object.keys(entry.args) : [],
      });
    }
  }

  const invalid: InvalidSavedWorkflowEntry[] = [];
  if (normalized.invalid !== undefined) {
    if (!Array.isArray(normalized.invalid)) return null;
    for (const entry of normalized.invalid) {
      if (!isPlainRecord(entry)) return null;
      const path = readTrimmedString(entry.path);
      if (path === undefined) return null;
      invalid.push({ path, reason: readTrimmedString(entry.reason) });
    }
  }

  return { workflows, templates, invalid, truncated: normalized.truncated === true };
}

/**
 * 结果读取顺序：**display 通道优先**——v4 wire 上 output.text
 * 是 formatModelContent 的 XML 风格投影，下面的 JSON 探针对它永不命中（会掉进
 * raw 兜底卡）；legacy JSON 探针保留，兜老会话与非 v4 宿主。一个都读不出来就交回
 * fallback——空列表与「读不懂」必须可分辨，不能把解析失败画成「这个项目里没有工作流」。
 */
export function readListSavedWorkflowsResult(
  toolCall: ToolCallBlockRenderContext["toolCallNode"]["toolCall"],
): ListSavedWorkflowsResult | null {
  const display = readToolResultDisplay(toolCall.raw);
  if (display?.kind === "saved_workflow_list") {
    return {
      workflows: display.workflows.map((entry) => ({
        name: entry.name,
        description: entry.description,
        whenToUse: entry.whenToUse,
        scope: entry.scope,
        path: entry.path,
        argNames: [...entry.argNames],
      })),
      templates: (display.templates ?? []).map((entry) => ({
        name: entry.name,
        description: entry.description,
        whenToUse: entry.whenToUse,
        pluginName: entry.pluginName,
        path: entry.path,
        argNames: [...entry.argNames],
      })),
      invalid: (display.invalid ?? []).map((entry) => ({
        path: entry.path,
        reason: entry.reason,
      })),
      truncated: display.truncated === true,
    };
  }

  const raw = isPlainRecord(toolCall.raw) ? toolCall.raw : null;
  for (const candidate of [toolCall.output, raw?.rawOutput, raw?.output, raw?.result]) {
    const result = readResultRecord(candidate);
    if (result) {
      return result;
    }
  }
  return null;
}
