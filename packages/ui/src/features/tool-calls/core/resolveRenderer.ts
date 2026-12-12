// ============================================================
// 工具卡 renderer 注册表：tool identity → 具体 renderer 组件
// ============================================================
// 从 ToolCallBlocks.tsx 拆出：这张表随工具种类线性增长，和 renderContext 装配叠在一处后
// ToolCallBlocks.tsx 越过 oxlint max-lines(400)（rows.ts → toolDisplay.ts 是同一先例）。
// 本文件只做纯分流，不含 JSX、不碰 context 装配，ToolCallBlocks.tsx 单向依赖它。

import { EditToolCallBlock } from "@/features/tool-calls/renderers/EditToolRenderer.js";
import { AgentToolCallBlock } from "@/features/tool-calls/renderers/AgentToolRenderer.js";
import { ChangesGroupToolCallBlock } from "@/features/tool-calls/renderers/ChangesGroupToolRenderer.js";
import { CreateWorkflowToolCallBlock } from "@/features/tool-calls/renderers/CreateWorkflowToolRenderer.js";
import { EscalateToolCallBlock } from "@/features/tool-calls/renderers/EscalateToolRenderer.js";
import { EvalWorkflowSnippetToolCallBlock } from "@/features/tool-calls/renderers/EvalWorkflowSnippetToolRenderer.js";
import { ExploreToolCallBlock } from "@/features/tool-calls/renderers/ExploreToolRenderer.js";
import { ExecuteToolCallBlock } from "@/features/tool-calls/renderers/ExecuteToolRenderer.js";
import { ExecuteGroupToolCallBlock } from "@/features/tool-calls/renderers/ExecuteGroupToolRenderer.js";
import { FallbackToolCallBlock } from "@/features/tool-calls/renderers/FallbackToolRenderer.js";
import { GitToolCallBlock } from "@/features/tool-calls/renderers/GitToolRenderer.js";
import { LspToolCallBlock } from "@/features/tool-calls/renderers/LspToolRenderer.js";
import {
  BuiltinUtilityToolCallBlock,
  isBuiltinUtilityToolCall,
} from "@/features/tool-calls/renderers/BuiltinUtilityToolRenderer.js";
import { GetWorkflowRunToolCallBlock } from "@/features/tool-calls/renderers/GetWorkflowRunToolRenderer.js";
import { ListModelsToolCallBlock } from "@/features/tool-calls/renderers/ListModelsToolRenderer.js";
import { ListSavedWorkflowsToolCallBlock } from "@/features/tool-calls/renderers/ListSavedWorkflowsToolRenderer.js";
import { ListWorkflowRunsToolCallBlock } from "@/features/tool-calls/renderers/ListWorkflowRunsToolRenderer.js";
import { ResumeWorkflowRunToolCallBlock } from "@/features/tool-calls/renderers/ResumeWorkflowRunToolRenderer.js";
import { ResolveWorkflowQuestionToolCallBlock } from "@/features/tool-calls/renderers/ResolveWorkflowQuestionToolRenderer.js";
import { SaveWorkflowToolCallBlock } from "@/features/tool-calls/renderers/SaveWorkflowToolRenderer.js";
import {
  isEscalateToolCall,
  isEvalWorkflowSnippetToolCall,
  isGetWorkflowRunToolCall,
  isListModelsToolCall,
  isListSavedWorkflowsToolCall,
  isListWorkflowRunsToolCall,
  isResolveWorkflowQuestionToolCall,
  isResumeWorkflowRunToolCall,
  isSaveWorkflowToolCall,
} from "@/features/workflow/model/workflowToolNames.js";
import {
  CuaToolCallBlock,
  isCuaToolCall,
} from "@/features/tool-calls/renderers/CuaToolRenderer.js";
import { CuaGroupToolCallBlock } from "@/features/tool-calls/renderers/CuaGroupToolRenderer.js";
import { GoalToolCallBlock } from "@/features/tool-calls/renderers/GoalToolRenderer.js";
import { NodeReplToolCallBlock } from "@/features/tool-calls/renderers/NodeReplToolRenderer.js";
import {
  McpToolCallBlock,
  readMcpToolPresentation,
} from "@/features/tool-calls/renderers/McpToolRenderer.js";
import { PlanGuidanceToolCallBlock } from "@/features/tool-calls/renderers/PlanGuidanceToolRenderer.js";
import { ReadToolCallBlock } from "@/features/tool-calls/renderers/ReadToolRenderer.js";
import { ReadSessionContextToolCallBlock } from "@/features/tool-calls/renderers/ReadSessionContextToolRenderer.js";
import { RespondToCoordinatorToolCallBlock } from "@/features/tool-calls/renderers/RespondToCoordinatorToolRenderer.js";
import { SearchToolCallBlock } from "@/features/tool-calls/renderers/SearchToolRenderer.js";
import { SendMessageToolCallBlock } from "@/features/tool-calls/renderers/SendMessageToolRenderer.js";
import { SkillToolCallBlock } from "@/features/tool-calls/renderers/SkillToolRenderer.js";
import { SubmitResultToolCallBlock } from "@/features/tool-calls/renderers/SubmitResultToolRenderer.js";
import { SwitchModeToolCallBlock } from "@/features/tool-calls/renderers/SwitchModeToolRenderer.js";
import { TaskOutputToolCallBlock } from "@/features/tool-calls/renderers/TaskOutputToolRenderer.js";
import { TaskStopToolCallBlock } from "@/features/tool-calls/renderers/TaskStopToolRenderer.js";
import { TodoToolCallBlock } from "@/features/tool-calls/renderers/TodoToolRenderer.js";
import { AskQuestionToolCallBlock } from "@/features/tool-calls/renderers/AskQuestionToolRenderer.js";
import { DirectoryRulesDeferredToolCall } from "@/features/tool-calls/renderers/DirectoryRulesDeferredToolRenderer.js";
import { resolveToolCallIdentity } from "@/features/tool-calls/model/toolIdentity.js";
import type { ToolCallBlockRenderContext } from "./shared.js";

export function resolveToolCallRenderer(context: ToolCallBlockRenderContext) {
  if (context.toolCallNode.toolCall.status === "deferred") return DirectoryRulesDeferredToolCall;
  if (context.toolCallNode.toolCall.kind === "changesGroup") {
    return ChangesGroupToolCallBlock;
  }
  if (context.toolCallNode.toolCall.kind === "executeGroup") {
    return ExecuteGroupToolCallBlock;
  }
  if (context.toolCallNode.toolCall.kind === "cuaGroup") {
    return CuaGroupToolCallBlock;
  }
  if (isCuaToolCall(context.toolCallNode.toolCall)) {
    return CuaToolCallBlock;
  }

  const identity = resolveToolCallIdentity(context.toolCallNode.toolCall);

  // 可复用工作流的两个工具按**工具名**先分流，刻意排在 family 之前。两个理由：
  // 它们今天不在 shared 的已知工具表里（identity 回 unknown，会掉进 raw JSON 兜底卡）；
  // 而一旦将来被登记进 `workflow` family，下面那条分支的兜底会把它们渲染成 CreateWorkflow 卡。
  // 按名字先判定让两种世界都成立。
  if (isSaveWorkflowToolCall(context.toolCallNode.toolCall)) {
    return SaveWorkflowToolCallBlock;
  }
  if (isListSavedWorkflowsToolCall(context.toolCallNode.toolCall)) {
    return ListSavedWorkflowsToolCallBlock;
  }

  // 观察类工作流三工具同款按名分流、同样排在 family 之前：它们不在已知工具表里（identity
  // 回 unknown → raw JSON 兜底卡），而 workflow family 的兜底是 CreateWorkflow 卡——
  // 按名先判定让「登记前/登记后」两种世界都成立（workflowToolNames 的同款理由）。
  if (isGetWorkflowRunToolCall(context.toolCallNode.toolCall)) {
    return GetWorkflowRunToolCallBlock;
  }
  if (isListWorkflowRunsToolCall(context.toolCallNode.toolCall)) {
    return ListWorkflowRunsToolCallBlock;
  }
  if (isEvalWorkflowSnippetToolCall(context.toolCallNode.toolCall)) {
    return EvalWorkflowSnippetToolCallBlock;
  }
  // ResumeWorkflowRun 恢复入口同款按名分流（理由同上：不在已知工具表里，且 workflow family
  // 兜底是 CreateWorkflow 卡——恢复卡必须抢在 family 之前认领自己的名字）。
  if (isResumeWorkflowRunToolCall(context.toolCallNode.toolCall)) {
    return ResumeWorkflowRunToolCallBlock;
  }
  // 模型目录同款按名分流：不按名认领，
  // 兜底卡会把模型面那段以 providerId 开头的 `<models>` 文本原样摊进聊天区。
  if (isListModelsToolCall(context.toolCallNode.toolCall)) {
    return ListModelsToolCallBlock;
  }

  // 升级问答两工具同款按名分流、同样排在 family 之前：它们不在已知工具表里（identity 回
  // unknown → raw JSON 兜底卡），而 workflow family 的兜底是 CreateWorkflow 卡——按名先判定让
  // 「登记前/登记后」两种世界都成立。`escalate`（子代理提问）与 `ResolveWorkflowQuestion`
  // （主代理作答）卡面完全不同，各认自己的名字。
  if (isEscalateToolCall(context.toolCallNode.toolCall)) {
    return EscalateToolCallBlock;
  }
  if (isResolveWorkflowQuestionToolCall(context.toolCallNode.toolCall)) {
    return ResolveWorkflowQuestionToolCallBlock;
  }
  if (isBuiltinUtilityToolCall(context.toolCallNode.toolCall)) {
    return BuiltinUtilityToolCallBlock;
  }

  // 宿主 Node REPL 也通过 MCP 注册，因此同样带有 mcp_tool presentation。
  // 通用 MCP 分流若先执行，会吞掉代码、错误栈和 artifact 等专用交互。
  // 先按可信 tool identity 保留 Node REPL renderer，再让其余 MCP 使用通用展示。
  if (identity.family === "node-repl") {
    return NodeReplToolCallBlock;
  }
  if (readMcpToolPresentation(context)) {
    return McpToolCallBlock;
  }

  // 当前工具名已经是固定集合。继续用正则扫 kind/title 的话，
  // 会把 TodoWrite 里的 Write 当成文件写入。这里先解析固定 tool identity，再按 family 分流；
  // LCode 历史投影的工具形态由 identity resolver 统一处理。
  switch (identity.family) {
    case "plan-guidance":
      return PlanGuidanceToolCallBlock;
    case "agent":
      return AgentToolCallBlock;
    case "todo":
      return TodoToolCallBlock;
    case "ask-user-question":
      return AskQuestionToolCallBlock;
    case "message":
      return identity.toolName === "RespondToCoordinator"
        ? RespondToCoordinatorToolCallBlock
        : SendMessageToolCallBlock;
    case "task-control":
      return identity.toolName === "TaskOutput" ? TaskOutputToolCallBlock : TaskStopToolCallBlock;
    case "skill":
      return SkillToolCallBlock;
    case "workflow":
      // family 内按工具名分派（`message` family 对 RespondToCoordinator 的同款先例）：
      // 工作流的两个工具卡面完全不同——一个是脚本/图，一个是 actor 提交的结果。
      return identity.toolName === "submit_result"
        ? SubmitResultToolCallBlock
        : CreateWorkflowToolCallBlock;
    case "session-context":
      return ReadSessionContextToolCallBlock;
    case "file-read":
      return ReadToolCallBlock;
    case "file-write":
      return EditToolCallBlock;
    case "explore":
      return ExploreToolCallBlock;
    case "switch-mode":
      return SwitchModeToolCallBlock;
    case "search":
      return identity.toolName === "LSP" ? LspToolCallBlock : SearchToolCallBlock;
    case "shell":
      return ExecuteToolCallBlock;
    case "git":
      return GitToolCallBlock;
    case "goal":
      return GoalToolCallBlock;
    default:
      return FallbackToolCallBlock;
  }
}
