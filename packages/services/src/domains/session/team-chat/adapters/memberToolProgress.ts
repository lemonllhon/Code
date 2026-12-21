import { win32 } from "node:path";
import type {
  LCodeMessageWithParts,
  LCodeSessionProjection,
  TeamMemberLiveTurn,
} from "@lcode/shared";
import { hasTeamMemorySecret } from "../domain/protocol.js";

type ToolActivity = NonNullable<TeamMemberLiveTurn["recentTools"]>[number];
type ProjectedCall = LCodeSessionProjection["activeToolCalls"][number];

function fileTarget(tool: string, input?: Record<string, unknown>): string | undefined {
  // 工具参数可能包含命令、正文、密钥或搜索表达式。只读取明确的文件字段，不使用通用输入摘要。
  if (!input) return;
  let path: unknown;
  switch (tool) {
    case "Read":
    case "Outline":
    case "Write":
    case "Edit":
    case "LSP":
      path = input.file_path ?? input.filePath;
      break;
    case "NotebookEdit":
      path = input.notebook_path;
      break;
    case "Grep":
    case "Glob":
      path = input.path;
      break;
    default:
      return;
  }
  if (
    typeof path !== "string" ||
    path.length > 4096 ||
    path.includes("://") ||
    /[\p{Cc}\p{Cf}]/u.test(path)
  )
    return;
  // 远端与 Host 平台可能不同，win32.basename 同时识别两种目录分隔符。
  const name = win32.basename(path).trim();
  if (name === "." || name === ".." || !/^[\p{L}\p{M}\p{N}_.@ ()[\]-]+$/u.test(name)) return;
  // 即使读文件失败，模型也可能把凭据误作路径。截断前复用群内的凭据检查。
  if (hasTeamMemorySecret("", name)) return;
  return name.slice(0, 120);
}

function mergedStatus(
  saved: ToolActivity["status"] | undefined,
  projected: ProjectedCall["status"] | undefined,
): ToolActivity["status"] {
  if (saved === "completed" || saved === "error") return saved;
  if (projected === "failed" || projected === "denied") return "error";
  if (projected === "completed") return "completed";
  return saved === "running" || projected === "running" ? "running" : "pending";
}

export function summarizeMemberTools(
  messages: readonly LCodeMessageWithParts[],
  activeToolCalls: readonly ProjectedCall[] = [],
) {
  // 快速调用可能在两次读取之间完成并从投影移除。以当前回复的工具记录为序，
  // 用投影补齐运行状态和未落盘调用，不能按名称合并同一批并行工具。
  const projected = new Map(activeToolCalls.map((call) => [call.toolCallId, call]));
  const activeNames = new Set<string>();
  const recentTools: ToolActivity[] = [];
  let toolCount = 0;
  let editedFiles = 0;
  function record(name: string, status: ToolActivity["status"], target?: string) {
    const tool = hasTeamMemorySecret("", name) ? "Tool" : name.slice(0, 120);
    toolCount += 1;
    if (tool === "Edit" || tool === "Write" || tool === "ApplyPatch" || tool === "NotebookEdit") {
      editedFiles += 1;
    }
    if (status === "pending" || status === "running") activeNames.add(tool);
    recentTools.push({ tool, status, ...(target ? { target } : {}) });
    if (recentTools.length > 12) recentTools.shift();
  }
  for (const message of messages) {
    if (message.info.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type !== "tool") continue;
      const call = projected.get(part.callId);
      projected.delete(part.callId);
      // CLI 工具处理器可以正常返回命令失败，只有结构化结果能区分它和正常完成。
      const result =
        part.state.status === "completed" ? part.state.metadata?.modelResult : undefined;
      const failed =
        result && typeof result === "object" && "isError" in result && result.isError === true;
      record(
        part.tool,
        failed ? "error" : mergedStatus(part.state.status, call?.status),
        fileTarget(part.tool, part.state.input),
      );
    }
  }
  for (const call of projected.values())
    record(call.toolName, mergedStatus(undefined, call.status));
  return { toolCount, editedFiles, activeTools: [...activeNames].slice(0, 8), recentTools };
}
