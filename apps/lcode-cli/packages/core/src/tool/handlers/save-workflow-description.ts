import { FACADE_DTS } from "@lcode/dynamic-workflow";
import { SAVED_WORKFLOW_GLOBAL_DIR, SAVED_WORKFLOW_PROJECT_DIR } from "@lcode/contracts";
import { compactWorkflowFacadeForDescription } from "./workflow-description-facade.js";

// 保留保存意图、编译 API 与原确认边界，教程由已有技能提供。
export const SAVE_WORKFLOW_TOOL_DESCRIPTION = [
  "Save a reusable workflow only when the user asks or agrees. Otherwise suggest it in prose and wait; never save unsolicited.",
  "scope chooses project (" +
    SAVED_WORKFLOW_PROJECT_DIR +
    ") or global (~/" +
    SAVED_WORKFLOW_GLOBAL_DIR +
    "). Reusing a name REPLACES its definition; confirmation shows overwrite status.",
  "Use script or script_path per schema. script_path reuses a named CreateWorkflow/AmendWorkflow draft without re-emitting it. The file is readable TypeScript with a lcode-workflow YAML comment; supplied metadata replaces any existing header. description required, whenToUse optional; reusable args declare type, optional description/required/default. Unknown, missing or wrong-typed run arguments fail before execution.",
  "The exact script typechecks before confirmation or writing; diagnostics mean nothing was written. Plain TypeScript with top-level await/return, strict typing, no declare/export/import or Node/web APIs. Use readable phase markers as CreateWorkflow requires. Run saved:{name,args} with CreateWorkflow; ListSavedWorkflows lists definitions, ListWorkflowRuns lists history.",
  "Current compiler facade:",
  "~~~ts",
  compactWorkflowFacadeForDescription(FACADE_DTS),
  "~~~",
  "Detailed saving guidance is in dynamic-workflows patterns.md; no extra document call is mandatory.",
].join("\n");
