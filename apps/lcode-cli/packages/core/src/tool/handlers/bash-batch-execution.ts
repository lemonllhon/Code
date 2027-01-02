import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BASH_BATCH_DEFAULT_BUDGET_BYTES,
  BASH_BATCH_TOOL_NAME,
  BashBatchInputSchema,
  CoreErrorType,
  createCoreError,
  type BashBatchInput,
  type BashBatchOutput,
  type BashOutput,
  type ExecutionRequest,
  type TraceContext,
} from "@lcode/contracts";
import { resolveBashTimeoutMs, type BashTimeoutPolicy } from "../bash-timeout-policy.js";
import { resolveToolWorkingDirectory } from "../path-policy.js";
import type { ToolExecutionContext } from "../types.js";
import { finalizeBatchOutput, type RawExecutedBatchJob } from "./bash-batch-budget.js";
import {
  normalizeAndValidateBatchJobs,
  runWithConcurrencyLimit,
  sanitizeBatchEnvKey,
  type NormalizedBatchJob,
} from "./bash-batch-validate.js";
import { assertBashGitPolicy } from "./bash-git-result-policy.js";
import { MAX_INLINE_OUTPUT_BYTES } from "./bash-execution.js";
import {
  applyBashReadFileStateEffects,
  invalidateUnconfirmedExecution,
} from "./bash-read-file-state.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";
import { supportsPosixCommandAnalysis } from "./shell-command-analysis.js";
import { attachToolExecutionTelemetry, buildBatchExecutionTelemetry } from "./tool-perf.js";

const MAX_WAVE_CONCURRENCY = 8;

export async function executeBashBatchHandler(
  input: unknown,
  context: ToolExecutionContext,
  timeoutPolicy: BashTimeoutPolicy,
): Promise<BashBatchOutput> {
  const parsed = BashBatchInputSchema.parse(input) as BashBatchInput;
  const executionPort = context.executionPort;
  if (!executionPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "ExecutionPort is not configured for BashBatch tool",
      {
        context: { toolCallId: context.toolCallId, toolName: BASH_BATCH_TOOL_NAME },
        recoverable: false,
      },
    );
  }

  const jobs = normalizeAndValidateBatchJobs(parsed, context.toolCallId);
  for (const job of jobs) {
    assertBashGitPolicy(job.cmd, context, BASH_BATCH_TOOL_NAME);
  }

  const baseCwd = resolveToolWorkingDirectory(parsed.cwd, {
    operation: "execute",
    workingDirectory: context.workingDirectory,
    workspaceRoot: context.workspaceRoot,
  });
  const budgetBytes = parsed.max_output_bytes ?? BASH_BATCH_DEFAULT_BUDGET_BYTES;
  const failFast = parsed.fail_fast === true;
  const hasDownstreamDependents = new Set(jobs.flatMap((j) => j.after));
  const startedAtMs = Date.now();

  const hasCustomUserShell =
    context.bashShellSelection?.source === "user-config" &&
    Boolean(context.bashShellSelection.path);
  const canAnalyzeReadOnly = supportsPosixCommandAnalysis(context.bashShellSelection);
  if (!hasCustomUserShell && executionPort.runBatch) {
    context.abortSignal?.throwIfAborted();
    const preparedJobs = jobs.map((spec) => ({
      id: spec.id,
      command: spec.cmd,
      ...(spec.cwd
        ? {
            cwd: resolveToolWorkingDirectory(spec.cwd, {
              operation: "execute",
              workingDirectory: baseCwd,
              workspaceRoot: context.workspaceRoot,
            }),
          }
        : {}),
      ...(spec.after.length > 0 ? { after: spec.after } : {}),
      timeoutMs: resolveBashTimeoutMs(spec.timeout, timeoutPolicy),
    }));
    // 根因：纯只读 BashBatch（如并发审查子代理执行 git diff/log/rg）此前仍触发 withLspInvalidation，会直接驱逐共享热 LSP 进程。
    // 修复依据：仅当所有子命令均通过 POSIX AST 只读分析时标记 readOnly: true，允许保留共享 LSP 热连接。
    const allJobsReadOnly =
      canAnalyzeReadOnly &&
      preparedJobs.length > 0 &&
      preparedJobs.every((job) =>
        isRuntimeReadOnlyBashCommand(job.command, {
          workingDirectory: job.cwd ?? baseCwd,
          workspaceRoot: context.workspaceRoot,
        }),
      );
    const batchRequest = {
      jobs: preparedJobs,
      cwd: baseCwd,
      workspaceRoot: context.workspaceRoot,
      ...(allJobsReadOnly ? { readOnly: true } : {}),
      defaultTimeoutMs: resolveBashTimeoutMs(parsed.timeout, timeoutPolicy),
      maxTotalInlineBytes: MAX_INLINE_OUTPUT_BYTES * jobs.length,
      failFast,
      ...(context.bashShellSelection?.path
        ? { shellProgram: context.bashShellSelection.path }
        : {}),
      ...(context.bashShellSelection?.dialect
        ? { shellDialect: context.bashShellSelection.dialect }
        : {}),
    };
    let nativeBatch;
    try {
      nativeBatch = await executionPort.runBatch(batchRequest, { signal: context.abortSignal });
    } catch (cause) {
      if (context.abortSignal?.aborted && cause === context.abortSignal.reason) throw cause;
      if (cause instanceof Error && "code" in cause && cause.code === "batch_preflight_failed")
        throw cause;
      await invalidateUnconfirmedExecution(context);
      // 原因：远端可能已写盘；普通代理异常不能作为重新派发整批的依据。
      throw Object.assign(
        new Error(
          cause instanceof Error && "code" in cause && cause.code === "outcome_unknown"
            ? cause.message
            : "outcome_unknown: Batch execution may have taken effect. Inspect the target before retrying.",
          { cause },
        ),
        { code: "outcome_unknown" },
      );
    }
    if (nativeBatch !== undefined) {
      const ids = new Set(jobs.map((job) => job.id));
      if (
        !nativeBatch ||
        !Array.isArray(nativeBatch.results) ||
        nativeBatch.results.length !== jobs.length ||
        !nativeBatch.results.every(
          (job) =>
            job &&
            ids.delete(job.id) &&
            typeof job.skipped === "boolean" &&
            (job.skipped ? !job.result : !!job.result),
        )
      ) {
        await invalidateUnconfirmedExecution(context);
        throw Object.assign(
          new Error(
            "outcome_unknown: Invalid batch completion. Inspect the target before retrying.",
          ),
          { code: "outcome_unknown" },
        );
      }
      const resultMap = new Map(nativeBatch.results.map((r) => [r.id, r] as const));
      const orderedRaw: RawExecutedBatchJob[] = [];
      for (const spec of jobs) {
        const entry = resultMap.get(spec.id);
        if (!entry || entry.skipped || !entry.result) {
          orderedRaw.push({ spec, skipped: true, combinedRawText: "", stderrText: "" });
          continue;
        }
        const res = entry.result;
        let stderrText = res.stderr.text || res.error?.message || "";
        try {
          await applyBashReadFileStateEffects({
            command: spec.cmd,
            context,
            output: {
              stdout: res.stdout.text,
              stderr: res.stderr.text,
              interrupted: res.timedOut || res.cancelled,
              status: res.status,
              exitCode: res.exitCode,
            } as BashOutput,
            result: res,
          });
        } catch {
          // 命令已经完成；读取状态同步失败只能附加提示，不能丢弃回执或重跑。
          context.readFileState?.clear();
          stderrText = [
            stderrText,
            "[LCode] Could not synchronize file read state. Read affected files again before editing.",
          ]
            .filter(Boolean)
            .join("\n");
        }
        orderedRaw.push({
          spec,
          skipped: false,
          result: res,
          combinedRawText: res.stdout.text,
          stderrText,
        });
      }
      return attachToolExecutionTelemetry(
        finalizeBatchOutput(orderedRaw, budgetBytes, Math.max(0, Date.now() - startedAtMs)),
        buildBatchExecutionTelemetry(orderedRaw, "execd-native"),
      );
    }
    context.abortSignal?.throwIfAborted();
  }

  const jobMap = new Map(jobs.map((j) => [j.id, j] as const));
  const pending = new Set(jobs.map((j) => j.id));
  const completed = new Map<string, RawExecutedBatchJob>();
  const failedIds = new Set<string>();
  const upstreamEnv: Record<string, string> = {};
  const tempFiles: string[] = [];
  let abortRemaining = false;

  try {
    while (pending.size > 0) {
      if (context.abortSignal?.aborted || abortRemaining) {
        const snapshot = Array.from(pending);
        for (const id of snapshot) {
          pending.delete(id);
          completed.set(id, {
            spec: jobMap.get(id)!,
            skipped: true,
            combinedRawText: "",
            stderrText: "",
          });
        }
        break;
      }

      const newlySkipped = [...pending].filter((id) =>
        jobMap.get(id)!.after.some((dep) => failedIds.has(dep)),
      );
      if (newlySkipped.length > 0) {
        for (const id of newlySkipped) {
          pending.delete(id);
          failedIds.add(id);
          completed.set(id, {
            spec: jobMap.get(id)!,
            skipped: true,
            combinedRawText: "",
            stderrText: "",
          });
        }
        continue;
      }

      const ready = [...pending]
        .filter((id) =>
          jobMap.get(id)!.after.every((dep) => completed.has(dep) && !failedIds.has(dep)),
        )
        .map((id) => jobMap.get(id)!);

      for (const spec of ready) {
        pending.delete(spec.id);
      }

      const waveOutcomes = await runWithConcurrencyLimit(
        ready,
        MAX_WAVE_CONCURRENCY,
        async (spec) => {
          const jobCwd = spec.cwd
            ? resolveToolWorkingDirectory(spec.cwd, {
                operation: "execute",
                workingDirectory: baseCwd,
                workspaceRoot: context.workspaceRoot,
              })
            : baseCwd;
          const request = buildBatchJobExecutionRequest({
            spec,
            cwd: jobCwd,
            upstreamEnv: spec.after.length > 0 ? { ...upstreamEnv } : undefined,
            context,
            timeoutPolicy,
          });
          const result = await executionPort.run(request, { signal: context.abortSignal });
          const syntheticOutput = {
            stdout: result.stdout.text,
            stderr: result.stderr.text,
            interrupted: result.timedOut || result.cancelled,
            status: result.status,
            exitCode: result.exitCode,
          } as BashOutput;
          await applyBashReadFileStateEffects({
            command: spec.cmd,
            context,
            output: syntheticOutput,
            result,
          });
          return {
            spec,
            skipped: false,
            result,
            combinedRawText: result.stdout.text,
            stderrText: result.stderr.text || result.error?.message || "",
          } satisfies RawExecutedBatchJob;
        },
      );

      for (const entry of waveOutcomes) {
        const res = entry.result!;
        const ok = res.status === "completed" && (res.exitCode === 0 || res.exitCode === undefined);
        if (!ok) {
          failedIds.add(entry.spec.id);
          if (failFast) abortRemaining = true;
        } else if (hasDownstreamDependents.has(entry.spec.id)) {
          const safeId = sanitizeBatchEnvKey(entry.spec.id);
          const trimmed = res.stdout.text.replace(/[\r\n]+$/u, "");
          upstreamEnv[`OUT_${safeId}`] =
            trimmed.length <= 16_384 ? trimmed : trimmed.slice(0, 8_192);
          if (res.stdout.artifactPath) {
            upstreamEnv[`FILE_${safeId}`] = res.stdout.artifactPath;
          } else {
            const tmpPath = join(
              tmpdir(),
              `lcode-batch-${process.pid}-${crypto.randomUUID()}-${safeId}.txt`,
            );
            try {
              await writeFile(tmpPath, res.stdout.text, "utf8");
              upstreamEnv[`FILE_${safeId}`] = tmpPath;
              tempFiles.push(tmpPath);
            } catch {
              // Non-fatal if OS temp dir is read-only.
            }
          }
        }
        completed.set(entry.spec.id, entry);
      }
    }
  } finally {
    await Promise.allSettled(tempFiles.map((filePath) => rm(filePath, { force: true })));
  }

  const orderedRaw = jobs.map((j) => completed.get(j.id)!);
  return attachToolExecutionTelemetry(
    finalizeBatchOutput(orderedRaw, budgetBytes, Math.max(0, Date.now() - startedAtMs)),
    buildBatchExecutionTelemetry(orderedRaw, "node"),
  );
}

function buildBatchJobExecutionRequest(params: {
  spec: NormalizedBatchJob;
  cwd: string;
  upstreamEnv?: Record<string, string>;
  context: ToolExecutionContext;
  timeoutPolicy: BashTimeoutPolicy;
}): ExecutionRequest {
  const { spec, cwd, upstreamEnv, context, timeoutPolicy } = params;
  const readOnly =
    supportsPosixCommandAnalysis(context.bashShellSelection) &&
    isRuntimeReadOnlyBashCommand(spec.cmd, {
      workingDirectory: cwd,
      workspaceRoot: context.workspaceRoot,
    });
  return {
    command: {
      mode: "shell",
      command: spec.cmd,
      shellProfile: "posix-bash",
      ...(context.bashShellSelection ? { shellOverride: context.bashShellSelection } : {}),
    },
    cwd,
    ...(readOnly ? { readOnly: true } : {}),
    ...(upstreamEnv && Object.keys(upstreamEnv).length > 0
      ? { env: { base: "inherit", set: upstreamEnv } }
      : {}),
    captureCwdAfterSuccess: false,
    timeoutMs: resolveBashTimeoutMs(spec.timeout, timeoutPolicy),
    outputLimit: {
      maxInlineBytes: MAX_INLINE_OUTPUT_BYTES,
      maxBufferBytes: MAX_INLINE_OUTPUT_BYTES,
      persistOutput: "on_truncate",
    },
    trace: {
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
      attributes: {
        toolCallId: context.toolCallId,
        toolName: BASH_BATCH_TOOL_NAME,
        jobId: spec.id,
      },
    } as unknown as TraceContext,
  };
}
