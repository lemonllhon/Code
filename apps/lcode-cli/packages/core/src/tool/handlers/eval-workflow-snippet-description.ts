import { SNIPPET_FACADE_DTS } from "@lcode/dynamic-workflow";
import { compactWorkflowFacadeForDescription } from "./workflow-description-facade.js";

export const EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION = [
  "Optional authoring test bench: compile/run a small TypeScript snippet synchronously with the real compiler, sandbox and world-read path. Not required before CreateWorkflow. /lemon uses CreateWorkflow directly. No durable run or background task is created.",
  "Exactly one source: code OR path; omit the unused field, not null/empty/placeholder. After conflict REMOVE path for inline code or REMOVE code for file input; preserve original snippet and valid timeout. If displayed signature requires both, report the contract mismatch instead of inventing placeholders.",
  "Plain interface/type, top-level await/final return; strict typing. No declare/export/import/process/fetch/fs, agent() or report(). world.run requires a command literal and confirmation; inspect nonzero exitCode values. log() is captured in order. Default wall timeout 60s, timeoutMs up to 600s; over-cap reads/results over 256KB fail. Diagnostics mean nothing executed: fix and resubmit.",
  "Current snippet compiler facade:",
  "~~~ts",
  compactWorkflowFacadeForDescription(SNIPPET_FACADE_DTS),
  "~~~",
].join("\n");
