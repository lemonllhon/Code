import { FACADE_DTS } from "@lcode/dynamic-workflow";
import { SAVED_WORKFLOW_PROJECT_DIR, WORKFLOW_DRAFTS_DIR } from "@lcode/contracts";
import { compactWorkflowFacadeForDescription } from "./workflow-description-facade.js";

// 编译 API 和硬规则仍常驻；详细指导迁入现有按需 patterns.md，不增加强制文档往返。
export const CREATE_WORKFLOW_TOOL_DESCRIPTION = [
  "Create a NEW dynamic workflow from TypeScript only when the user explicitly requests a workflow or its command; then use this tool, not Agent or doing it inline. Inspecting a workflow does not authorize creation.",
  "Pass exactly one source: script (complete inline code), path (existing file), or saved:{name,args}. ListSavedWorkflows discovers saved definitions, not runs. Saved arguments are validated before execution.",
  "Inline scripts are saved under " +
    WORKFLOW_DRAFTS_DIR +
    " even on diagnostics. Edit the named draft and resubmit with path; never paste the whole script again. Project definitions: " +
    SAVED_WORKFLOW_PROJECT_DIR +
    ".",
  "The exact script typechecks before user confirmation and background execution. Diagnostics mean it did not run. Completion arrives by notification. Revise existing runs with AmendWorkflow; resume stopped non-superseded runs with ResumeWorkflowRun after GetWorkflowRun. Preserve user stop intent and resolve provider errors first; do not create a replacement to resume.",
  "Current compiler facade:",
  "~~~ts",
  compactWorkflowFacadeForDescription(FACADE_DTS),
  "~~~",
  "Authoring rules:",
  "- Plain interface/type declarations, top-level await and final return; strict typing. No declare/export/import or Node/web APIs (process/fetch/fs). find()/match()/get() can be undefined/null.",
  "- world.run executes real commands: command is a compile-time string literal; dynamic values go in args. Inspect nonzero exitCode values; spawn/timeouts and outputs over 256KB reject. Default timeout 300s, override with timeoutMs.",
  "- Give each ask one deliverable, input paths, allowed/excluded scope and a stop condition. Start independent read-only investigations before awaiting results. Respect real dependencies, same-actor FIFO and a single writer for shared files. Join after writes settle before final integrated checks.",
  "- Run the repository's deciding checks; confirm actionable findings independently or by a deciding command. Centralize checks; skipped checks remain unverified. Do not reduce validation to claim completion.",
  '- Cover stages with standalone phase("human-readable name") literals in the user\'s language; each phase contains an ask or world.run. Agent names are readable, unique per run and stable across revisions for reuse.',
  "- Return conclusion, evidence, verification and gaps. Publish user-facing deliverables with artifact.* and mark one primary if several; do not duplicate published content in the model-facing return.",
  "- Provider retries/admission are runtime-owned: do not add provider retry loops or change concurrency for provider errors. max_concurrency only if the user requests a limit. subagent_model only if the user requests that subagent model; the main model, reasoning and speed stay unchanged. ListModels discovers host models.",
  "- EvalWorkflowSnippet is optional; /lemon submits directly. Detailed examples and repair guidance: dynamic-workflows skill and patterns.md. The full current facade and hard rules stay available without a content plugin.",
].join("\n");
