import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "../../index.js";

export interface ActionBatchStep {
  method:
    | "left_click"
    | "left_click_drag"
    | "scroll"
    | "type"
    | "set_value"
    | "select_text"
    | "key"
    | "perform_action"
    | "paste"
    | "wait_settled"
    | "highlight_screen"
    | "show_guide"
    | "clear_overlay";
  args?: Record<string, unknown>;
}

export interface ActionBatchResult {
  ok: boolean;
  aborted: boolean;
  completedSteps: number;
  totalSteps: number;
  failedStepIndex?: number;
  errorCode?: string;
  errorMessage?: string;
  actionSent: boolean;
  dispatchStatus: "sent" | "possibly_sent" | "not_sent";
  results: Array<Record<string, unknown>>;
}

export declare function executeActionBatch(params: {
  runtime: ComputerUseRuntime;
  context: ComputerUseRuntimeContext;
  steps: readonly ActionBatchStep[];
  signal?: AbortSignal;
  onVisualAction?: (event: {
    toolName: string;
    arguments: Record<string, unknown>;
    context: ComputerUseRuntimeContext;
  }) => void;
  onStepProgress?: (info: { index: number; total: number; method: string }) => void;
  verifyWindow?: (step: ActionBatchStep, index: number) => Promise<boolean>;
}): Promise<ActionBatchResult>;
