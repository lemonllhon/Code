import {
  BashInputSchema,
  CoreErrorType,
  createCoreError,
  type BackgroundExecutionStartResult,
  type BashInput,
  type BashOutput,
  type ExecutionRequest,
  type TraceContext,
} from "@lcode/contracts";
import {
  shouldInjectEmbeddedSearchBashPrelude,
  supportsEmbeddedSearchShellSelection,
} from "../../embedded-search/shell.js";
import { resolveBashTimeoutMs, type BashTimeoutPolicy } from "../bash-timeout-policy.js";
import { resolveToolWorkingDirectory } from "../path-policy.js";
import type { ToolExecutionContext } from "../types.js";
import { supportsBashBackgroundLifecycle } from "./bash-background-lifecycle.js";
import { isBashAutoBackgroundEligible } from "./bash-background-policy.js";
import { assertManagedCuaInput } from "./bash-cua-input.js";
import { decideBashCwdPolicy } from "./bash-cwd-policy.js";
import {
  createBashBackgroundPerformanceTelemetry,
  createEmptyBashPerformanceTelemetry,
  toBashOutput,
  type BashProgressTiming,
} from "./bash-output.js";
import { applyBashReadFileStateEffects } from "./bash-read-file-state.js";
import { attachToolExecutionTelemetry } from "./tool-perf.js";
import { assertGitNetworkResultVisible } from "./bash-git-result-policy.js";
import { analyzeBashCommand } from "./bash-command-parser.js";
import {
  analysisContainsEmbeddedSearchShellFunction,
  analysisContainsPushdOrPopd,
} from "./bash-git-runtime-safety.js";
import { isRuntimeReadOnlyBashCommand } from "./bash-semantics.js";
import { supportsPosixCommandAnalysis } from "./shell-command-analysis.js";
import {
  createExecutionRunOptions,
  startBashCommandTelemetry,
  finishBashCommandTelemetry,
} from "./bash-execution-telemetry.js";

export const MAX_INLINE_OUTPUT_BYTES = 30_000;
const MAX_RUNTIME_PERSISTED_OUTPUT_BYTES = 5 * 1024 * 1024 * 1024;

export async function executeBashHandler(
  input: unknown,
  context: ToolExecutionContext,
  timeoutPolicy: BashTimeoutPolicy,
): Promise<BashOutput> {
  const parsed = BashInputSchema.parse(input) as BashInput;
  assertGitNetworkResultVisible(parsed.command);
  const executionPort = context.executionPort;

  if (!executionPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "ExecutionPort is not configured for Bash tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Bash",
        },
        recoverable: false,
      },
    );
  }

  if (parsed.command.trim().length === 0) {
    const commandTelemetry = startBashCommandTelemetry(parsed, context);
    commandTelemetry?.finishCompleted();
    return emptyBashOutput(parsed);
  }

  await assertManagedCuaInput(parsed.command, context);
  const request = createExecutionRequest(parsed, context, timeoutPolicy);
  const progressTiming: BashProgressTiming = {};
  const commandTelemetry = startBashCommandTelemetry(parsed, context);
  const runOptions = createExecutionRunOptions(context, progressTiming, commandTelemetry);
  // 后台命令完成后 runTaskNotificationBatch 会另起一轮通知 turn，该 turn 不带
  // turnExecutionModel，闲时 turn 结束/失败后就会落到用户自己的套餐上跑完整 agent loop。
  // 与 subagent runner 的 BACKGROUND_UNAVAILABLE 对称：闲时 turn 拒绝显式后台，也关闭超时自动转后台。
  const eligibleForAutoBackground = isBashAutoBackgroundEligible(parsed);
  const backgroundLifecyclePort = supportsBashBackgroundLifecycle(executionPort)
    ? executionPort
    : undefined;

  if (parsed.run_in_background && !backgroundLifecyclePort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "ExecutionPort does not support the Bash background lifecycle",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Bash",
        },
        recoverable: false,
      },
    );
  }

  const runCommand = async () =>
    parsed.run_in_background && backgroundLifecyclePort
      ? backgroundLifecyclePort.runBashWithBackgroundLifecycle(
          request,
          { mode: "explicit" },
          runOptions,
        )
      : eligibleForAutoBackground && backgroundLifecyclePort
        ? backgroundLifecyclePort.runBashWithBackgroundLifecycle(
            request,
            { mode: "auto_on_timeout" },
            runOptions,
          )
        : {
            kind: "foreground" as const,
            result: await executionPort.run(request, runOptions),
          };
  const runResult = commandTelemetry
    ? await commandTelemetry.run(async () => {
        const observed = await runCommand();
        if (observed.kind === "backgrounded") {
          commandTelemetry.finishBackgrounded();
        } else {
          finishBashCommandTelemetry(commandTelemetry, observed.result);
        }
        return observed;
      })
    : await runCommand();

  if (runResult.kind === "backgrounded") {
    return toBackgroundedBashOutput(runResult.task, parsed);
  }

  const result = runResult.result;
  const cwdDecision = decideBashCwdPolicy({
    status: result.status,
    exitCode: result.exitCode,
    resolvedCwd: result.resolvedCwd,
    workspaceRoot: context.workspaceRoot,
    runtimeScope: context.runtimeScope,
  });
  if (cwdDecision.nextWorkingDirectory) {
    // 主线程 Bash 成功后会保留项目内 cwd；
    // 离开项目边界时 reset 回原始工作区，并把 reset 文案放进 Bash stderr。
    await context.setWorkingDirectory?.(cwdDecision.nextWorkingDirectory);
  }
  const output = await toBashOutput(result, parsed, context, {
    progressTiming,
    stderrSuffix: cwdDecision.stderrSuffix,
  });
  await applyBashReadFileStateEffects({
    command: parsed.command,
    context,
    output,
    result,
  });
  return output;
}

function emptyBashOutput(input: BashInput): BashOutput {
  return attachToolExecutionTelemetry(
    {
      stdout: "",
      stderr: "",
      interrupted: false,
      isImage: false,
      noOutputExpected: false,
      status: "completed",
      dangerouslyDisableSandbox: input.dangerouslyDisableSandbox,
    },
    createEmptyBashPerformanceTelemetry(input),
  );
}

function toBackgroundedBashOutput(
  task: BackgroundExecutionStartResult,
  input: BashInput,
): BashOutput {
  return attachToolExecutionTelemetry(
    {
      stdout: "",
      stderr: "",
      interrupted: false,
      status: "backgrounded",
      backgroundTaskId: task.taskId,
      ...(input.run_in_background === true ? {} : { backgroundedOnTimeout: true }),
      rawOutputPath: task.outputPath,
      persistedOutputPath: task.outputPath,
      stdoutPersistedOutputPath: task.stdoutPersistedOutputPath,
      stderrPersistedOutputPath: task.stderrPersistedOutputPath,
      dangerouslyDisableSandbox: input.dangerouslyDisableSandbox,
    },
    createBashBackgroundPerformanceTelemetry(input),
  );
}

function createExecutionRequest(
  input: BashInput,
  context: ToolExecutionContext,
  timeoutPolicy: BashTimeoutPolicy,
): ExecutionRequest {
  const shellSelection = context.bashShellSelection;
  const cwd = resolveToolWorkingDirectory(undefined, {
    operation: "execute",
    workingDirectory: context.workingDirectory,
    workspaceRoot: context.workspaceRoot,
  });
  const bashPrelude =
    shouldInjectEmbeddedSearchBashPrelude() &&
    context.embeddedSearch?.enabled === true &&
    context.embeddedSearch.backend &&
    supportsEmbeddedSearchShellSelection(shellSelection)
      ? {
          kind: "embedded-search" as const,
          backend: context.embeddedSearch.backend,
          ...(context.embeddedSearch.findAndGrepEnabled === false
            ? { findAndGrepEnabled: false }
            : {}),
        }
      : undefined;
  const readOnly =
    supportsPosixCommandAnalysis(shellSelection) &&
    isRuntimeReadOnlyBashCommand(input.command, {
      workingDirectory: cwd,
      workspaceRoot: context.workspaceRoot,
    });
  // 原因：旧实现用原始文本正则 `!/\b(?:cd|pushd|popd|find|grep)\b/u` 判定直通资格，把指向当前目录的冗余 `cd <cwd>`
  // 以及 `git log --grep=...` 等字面量参数全部误打回 Tier-2 NodeExecutionAdapter；
  // 修复依据：基于 AST 命令节点判定，允许同目录无副作用静态 `cd` 与非命令位 `find`/`grep` 参数直通 lcode-execd。
  const fastForegroundEligible = isFastForegroundBashCommand({
    command: input.command,
    cwd,
    embeddedFindAndGrepActive: Boolean(bashPrelude && bashPrelude.findAndGrepEnabled !== false),
    runInBackground: input.run_in_background,
    shellSelection,
    workspaceIdentity: context.workspaceIdentity,
    workspaceRoot: context.workspaceRoot,
  });
  const daemonLifecycleEligible = isDaemonLifecycleBashCommand({
    runInBackground: input.run_in_background,
    shellSelection,
    workspaceIdentity: context.workspaceIdentity,
  });
  return {
    command: {
      mode: "shell",
      command: input.command,
      shellProfile: "posix-bash",
      ...(shellSelection ? { shellOverride: shellSelection } : {}),
    },
    cwd,
    ...(context.workspaceRoot ? { workspaceRoot: context.workspaceRoot } : {}),
    ...(readOnly ? { readOnly: true } : {}),
    ...(bashPrelude ? { bashPrelude } : {}),
    ...(fastForegroundEligible ? { fastForegroundEligible: true } : {}),
    ...(daemonLifecycleEligible ? { daemonLifecycleEligible: true } : {}),
    captureCwdAfterSuccess: input.run_in_background ? undefined : true,
    timeoutMs: resolveBashTimeoutMs(input.timeout, timeoutPolicy),
    outputLimit: {
      maxInlineBytes: MAX_INLINE_OUTPUT_BYTES,
      maxBufferBytes: MAX_INLINE_OUTPUT_BYTES,
      maxPersistedBytes: MAX_RUNTIME_PERSISTED_OUTPUT_BYTES,
      persistOutput: input.run_in_background ? "always" : "on_truncate",
    },
    sandbox: {
      enabled: !input.dangerouslyDisableSandbox,
      dangerouslyDisableSandbox: input.dangerouslyDisableSandbox,
    },
    trace: {
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
      attributes: {
        toolCallId: context.toolCallId,
        toolName: "Bash",
      },
    } as unknown as TraceContext,
  };
}

export function isFastForegroundBashCommand(input: {
  command: string;
  cwd: string;
  embeddedFindAndGrepActive?: boolean;
  runInBackground?: boolean;
  shellSelection: ToolExecutionContext["bashShellSelection"];
  workspaceIdentity?: string;
  workspaceRoot?: string;
}): boolean {
  if (input.runInBackground) return false;
  if (input.workspaceIdentity) return false;
  if (input.shellSelection?.source === "user-config") return false;
  if (!supportsPosixCommandAnalysis(input.shellSelection)) return false;

  const analysis = analyzeBashCommand(input.command);
  if (analysis.hasParseErrors || analysis.hasUnsupportedSyntax || analysis.hasDynamicWords) {
    return false;
  }
  const runtimeContext = {
    workingDirectory: input.cwd,
    workspaceRoot: input.workspaceRoot,
  };
  if (analysisContainsPushdOrPopd(analysis.commands)) {
    return false;
  }
  if (
    input.embeddedFindAndGrepActive !== false &&
    analysisContainsEmbeddedSearchShellFunction(analysis.commands, {
      shellDialect: input.shellSelection?.dialect,
    })
  ) {
    return false;
  }
  return isRuntimeReadOnlyBashCommand(input.command, runtimeContext);
}

export function isDaemonLifecycleBashCommand(input: {
  runInBackground?: boolean;
  shellSelection: ToolExecutionContext["bashShellSelection"];
  workspaceIdentity?: string;
}): boolean {
  if (input.runInBackground) return false;
  if (input.workspaceIdentity) return false;
  if (input.shellSelection?.source === "user-config") return false;
  const dialect = input.shellSelection?.dialect;
  if (dialect === "fish" || dialect === "nushell" || dialect === "custom") return false;
  return true;
}
