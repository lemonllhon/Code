// 回放导出桶。
//
// 下游浏览器端回放页面要在**静态数据**上装配 run 详情页：board（WorkflowRunGraphSection）、只读
// SessionPane、折叠分区的表头栏，以及它们需要的 Provider 与数据层缝。这些组件本来
// 只在包内被 App 使用、不在 index 导出；这里集中放出一份，不改任何组件行为。
//
// 纪律：只 re-export，不定义任何东西。
//
// run 侧板的 Results / 事件日志 /
// Script 三节已从产品里撤走，对应的三个组件随之删除，这里的条目也一并去掉。事件行的纯
// 格式化器 `workflowRunEventLines` 与它那批 i18n 键**保留**：它不是被撤掉的那块 UI，
// 而是 journal 事件的展示规则，浏览器端回放仍在静态数据上用它。
export {
  SessionPane,
  type SessionPaneProps,
} from "@/features/conversation/timeline/SessionPane.js";
export {
  V4ConversationContext,
  type V4ConversationContextValue,
} from "@/features/conversation/timeline/V4ConversationContext.js";
export {
  SessionDataLayer,
  type SessionLease,
} from "@/features/conversation/transport/sessionDataLayer.js";
export type {
  ConversationTransport,
  ConversationAttachmentReadParams,
} from "@/features/conversation/transport/transport.js";
export { WorkflowRunPhaseList } from "@/features/workflow/run-pane/WorkflowRunPhaseList.js";
export { WorkflowRunSectionToggle } from "@/features/workflow/run-pane/WorkflowRunSectionToggle.js";
export {
  workflowRunEventLines,
  workflowRunResultView,
  type WorkflowActorInstance,
  type WorkflowRunEventItem,
  type WorkflowRunEventLine,
} from "@/features/workflow/run-pane/workflowRunPanel.js";
export { WorkflowTimeline } from "@/features/workflow/timeline/WorkflowTimeline.js";
export { buildWorkflowTimeline } from "@/features/workflow/timeline/timeline-model.js";
export type { WorkflowCausalityGraphData } from "@/features/workflow/graph/types.js";
export { workflowRunOverlay } from "@/features/workflow/graph/run-status.js";
export { TooltipProvider } from "@/components/ui/tooltip.js";
export { ServiceProvider } from "@/shared/hooks/useServices.js";
export { PlatformProvider } from "@/shared/hooks/usePlatform.js";
export { StoreProvider, useLCodeStore } from "@/shared/store/StoreProvider.js";
export { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";
export { DiffsWorkerPoolProvider } from "@/features/preview/workers/DiffsWorkerPoolProvider.js";
export { LCodeIntlProvider, useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
export { Button } from "@/components/ui/button.js";
export { cn } from "@/shared/lib/utils.js";
