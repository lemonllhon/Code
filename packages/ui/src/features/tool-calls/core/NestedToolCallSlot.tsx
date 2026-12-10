import type { ComponentType } from "react";
import type { MessageFileLinkTarget } from "@/features/conversation/markdown-elements/message.js";
import type { CodeViewerSource } from "@/features/preview/model/codeViewer.js";
import type { TaskChatToolCallTreeNode } from "@/features/tool-calls/model/toolCallTree.js";
import type { ToolCallBlockRenderContext } from "./fileSummaryTypes.js";

export interface NestedToolCallBlockProps {
  toolCallNode: TaskChatToolCallTreeNode;
  depth?: number;
  workspacePath: string;
  theme?: ToolCallBlockRenderContext["theme"];
  codePreviewSettings?: ToolCallBlockRenderContext["codePreviewSettings"];
  showIcon?: boolean;
  cuaAppIconClassName?: ToolCallBlockRenderContext["cuaAppIconClassName"];
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenAutomationsMain?: (automationId?: string) => void;
  onOpenPlanDetail?: ToolCallBlockRenderContext["onOpenPlanDetail"];
  onOpenWorkflowRun?: ToolCallBlockRenderContext["onOpenWorkflowRun"];
  onLoadFullToolCallFields?: (toolId: string) => Promise<boolean | void> | boolean | void;
  suppressSourceLabel?: boolean;
  showTodoToolCalls?: boolean;
  disableSummaryContentAnimation?: boolean;
  animateDiffCountOnMount?: boolean;
  streamingEntranceActive?: boolean;
  streamingEntranceKeyPrefix?: string;
}

let registeredNestedRenderer: ComponentType<NestedToolCallBlockProps> | null = null;

export function registerNestedToolCallRenderer(
  renderer: ComponentType<NestedToolCallBlockProps>,
): void {
  registeredNestedRenderer = renderer;
}

export function NestedToolCallBlock(props: NestedToolCallBlockProps) {
  const Renderer = registeredNestedRenderer;
  if (!Renderer) {
    return null;
  }
  return <Renderer {...props} />;
}
