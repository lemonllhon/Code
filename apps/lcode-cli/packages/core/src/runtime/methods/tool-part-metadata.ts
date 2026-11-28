import {
  COMPLETED_TOOL_PART_METADATA_SCHEMA_VERSION,
  type CompletedToolPartMetadata,
  type ToolExecutionResult,
} from "../deps.js";
import { BashOutputSchema } from "@lcode/contracts";
import { createMcpToolDisplay } from "../../tool/executor/result-display.js";
import { bashExecutionStatus } from "../../tool/handlers/bash-execution-status.js";
import { isErrorForToolResult } from "../helpers/tool-result.js";

export function mcpToolPartMetadata(
  presentation: { serverName: string; toolName: string; description?: string } | undefined,
): CompletedToolPartMetadata | undefined {
  const display = createMcpToolDisplay(presentation);
  return display
    ? { schemaVersion: COMPLETED_TOOL_PART_METADATA_SCHEMA_VERSION, display }
    : undefined;
}

export function completedToolPartMetadata(
  result: ToolExecutionResult,
  isError = isErrorForToolResult(result),
): CompletedToolPartMetadata {
  const serialization = result.serialization
    ? {
        truncated: result.serialization.truncated,
        originalBytes: result.serialization.originalBytes,
        returnedBytes: result.serialization.returnedBytes,
        budgetStrategy: result.serialization.budgetStrategy,
        ...(result.serialization.artifactPath
          ? { artifactPath: result.serialization.artifactPath }
          : {}),
      }
    : undefined;
  const bash = result.toolName === "Bash" ? BashOutputSchema.safeParse(result.output) : undefined;
  const execution = bash?.success ? bashExecutionStatus(bash.data) : undefined;
  return {
    schemaVersion: COMPLETED_TOOL_PART_METADATA_SCHEMA_VERSION,
    // handler 正常结束也可能返回命令错误或后台任务，冷恢复不能仅凭 part.completed 判断。
    modelResult: {
      isError,
      ...(bash ? { bashTerminal: execution?.exitCode != null && !bash.data?.signal } : {}),
    },
    ...(execution ? { execution } : {}),
    ...(result.display ? { display: result.display } : {}),
    ...(serialization ? { serialization } : {}),
    // resume 需要恢复模型当时真实读到的文件快照；只依赖 tool_result 文本
    // 会把主路径绑死在 provider 展示格式上，所以新 session 结构化持久化 read-state。
    ...(!isError && result.fileMutation ? { fileMutation: result.fileMutation } : {}),
    ...(result.readFileStateMetadata ? { readFileState: result.readFileStateMetadata } : {}),
    ...(result.capabilityDiscovery ? { capabilityDiscovery: result.capabilityDiscovery } : {}),
  };
}
