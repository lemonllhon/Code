import {
  BASH_BATCH_DEFAULT_BUDGET_BYTES,
  BASH_BATCH_MAX_BUDGET_BYTES,
  BASH_BATCH_TOOL_NAME,
  BashBatchInputJsonSchema,
  BashBatchInputSchema,
  BashBatchOutputJsonSchema,
  BashBatchOutputSchema,
  type BashBatchOutput,
  type ModelMessageContent,
} from "@lcode/contracts";
import {
  DEFAULT_BASH_TIMEOUT_POLICY,
  resolveBashTimeoutMs,
  type BashTimeoutPolicy,
} from "../bash-timeout-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import { executeBashBatchHandler } from "./bash-batch-execution.js";
import {
  resolveBashBatchPermissionCapability,
  resolveBashBatchPermissionRulePolicy,
} from "./bash-batch-permission.js";

const BASH_BATCH_DESCRIPTION = [
  "Execute multiple shell commands concurrently (`cmds`) or as an explicit dependency DAG (`jobs`) in a single turn with a shared output budget.",
  "",
  "- Prefer `BashBatch` whenever you need 2+ independent shell checks (e.g., `git status -s`, `git diff --stat`, `rg`, `wc -l`, `tsc --noEmit`, `cargo check`) so they complete in 1 model turn instead of sequential turns.",
  "- Use `cmds: [\"cmd1\", \"cmd2\"]` for parallel independent commands (optional top-level `timeout` in ms applies to each command, max 600000).",
  "- Use `jobs: [{ id: \"a\", cmd: \"...\" }, { id: \"b\", cmd: \"... $OUT_a\", after: [\"a\"] }]` when downstream commands depend on upstream stdout (`$OUT_<id>`) or full output file (`$FILE_<id>`), or need per-job `timeout` / `cwd` overrides.",
  "- Pure read-only batches execute concurrently without approval prompts and never mutate session working directory.",
].join("\n");

export function formatBashBatchModelContent(output: unknown): ModelMessageContent {
  const parsed = BashBatchOutputSchema.safeParse(output);
  if (!parsed.success) {
    return typeof output === "string" ? output : (JSON.stringify(output) ?? String(output));
  }
  const data: BashBatchOutput = parsed.data;
  const header = `[BashBatch ${data.status}: ${data.succeededJobs}/${data.totalJobs} succeeded${
    data.failedJobs > 0 ? `, ${data.failedJobs} failed` : ""
  }${data.skippedJobs > 0 ? `, ${data.skippedJobs} skipped` : ""} in ${Math.round(data.durationMs)}ms | ${data.totalOutputBytes}/${data.budgetBytes}B]`;

  const sections = data.jobs.map((job) => {
    const tag =
      job.status === "skipped"
        ? "SKIP"
        : job.status === "completed"
          ? job.exitCode !== undefined && job.exitCode !== 0
            ? `OK(exit=${job.exitCode})`
            : "OK"
          : `ERR(exit=${job.exitCode ?? job.status})`;
    const lines = [`=== [${job.id}] ${tag} (${Math.round(job.durationMs)}ms) $ ${job.command} ===`];
    const out = job.stdout.trimEnd();
    const err = job.stderr.trimEnd();
    if (out) lines.push(out);
    if (err) lines.push(err);
    if (!out && !err && job.status !== "skipped") lines.push("(no output)");
    if (job.truncated) {
      lines.push(
        job.rawOutputPath
          ? `[truncated to batch budget; full output saved at ${job.rawOutputPath}]`
          : "[truncated to batch budget]",
      );
    }
    return lines.join("\n");
  });

  return [header, ...sections].join("\n\n");
}

const bashBatchHandler: ToolHandler = (input, context) =>
  executeBashBatchHandler(input, context, DEFAULT_BASH_TIMEOUT_POLICY);

export const bashBatchToolEntry: ToolEntry = {
  capability: "Execute parallel or DAG-ordered shell commands in one turn with distilled output",
  metadata: {
    name: BASH_BATCH_TOOL_NAME,
    description: BASH_BATCH_DESCRIPTION,
    readOnly: false,
    destructive: false,
    concurrentSafe: false,
    timeoutMs: DEFAULT_BASH_TIMEOUT_POLICY.defaultTimeoutMs,
    maxOutputBytes: BASH_BATCH_MAX_BUDGET_BYTES,
    sideEffectScope: "system",
    riskLevel: "high",
    needsApproval: true,
  },
  formatModelContent: formatBashBatchModelContent,
  handler: bashBatchHandler,
  resolveTimeoutBudgetMs: (input) => {
    const parsed = BashBatchInputSchema.safeParse(input);
    if (!parsed.success) return DEFAULT_BASH_TIMEOUT_POLICY.defaultTimeoutMs;
    // 原因：模型在 cmds 并行门禁中常传顶层 timeout（或字符串数字），或仅在 jobs[i].timeout 指定 600000ms；
    // 外层执行器看门狗必须按批次内最大有效超时同步放宽预算，避免子任务尚未超时就被外层默认 300s 误杀。
    const requested = Math.max(
      parsed.data.timeout ?? 0,
      ...(parsed.data.jobs?.map((job) => job.timeout ?? 0) ?? []),
    );
    return resolveBashTimeoutMs(requested > 0 ? requested : undefined, DEFAULT_BASH_TIMEOUT_POLICY);
  },
  resolvePermissionCapability: resolveBashBatchPermissionCapability,
  resolvePermissionRulePolicy: resolveBashBatchPermissionRulePolicy,
  inputSchema: BashBatchInputJsonSchema,
  outputSchema: BashBatchOutputJsonSchema,
  runtimeInputSchema: BashBatchInputSchema,
  runtimeOutputSchema: BashBatchOutputSchema,
  permission: {
    permission: "bash",
    reason: "BashBatch executes multiple shell commands that may affect workspace or system state",
    riskLevel: "high",
    sideEffectScope: "system",
    needsApproval: true,
    patternSources: ["command"],
    alwaysAllowPatternSources: ["command"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: BASH_BATCH_MAX_BUDGET_BYTES,
    maxModelBytes: BASH_BATCH_MAX_BUDGET_BYTES,
    strategy: "artifact",
    preview: {
      maxBytes: BASH_BATCH_DEFAULT_BUDGET_BYTES,
      direction: "head",
    },
    artifact: {
      enabled: true,
      retention: "session",
    },
  },
  timeout: {
    defaultMs: DEFAULT_BASH_TIMEOUT_POLICY.defaultTimeoutMs,
    maxMs: DEFAULT_BASH_TIMEOUT_POLICY.maxTimeoutMs,
    allowCallOverride: true,
    cleanupGraceMs: 6_000,
  },
  cancellation: {
    supported: true,
    cleanup: "bestEffort",
    userVisibleMessage: "BashBatch was cancelled and active commands were stopped",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

export function createBashBatchToolEntry(
  options: { bashTimeoutPolicy?: BashTimeoutPolicy } = {},
): ToolEntry {
  const timeoutPolicy = options.bashTimeoutPolicy ?? DEFAULT_BASH_TIMEOUT_POLICY;
  return {
    ...bashBatchToolEntry,
    handler: (input, context) => executeBashBatchHandler(input, context, timeoutPolicy),
    metadata: {
      ...bashBatchToolEntry.metadata,
      timeoutMs: timeoutPolicy.defaultTimeoutMs,
    },
    timeout: {
      defaultMs: timeoutPolicy.defaultTimeoutMs,
      maxMs: timeoutPolicy.maxTimeoutMs,
      allowCallOverride: true,
      cleanupGraceMs: 6_000,
    },
  };
}
