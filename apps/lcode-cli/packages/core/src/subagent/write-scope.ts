import {
  AgentErrorCode,
  CoreErrorType,
  createCoreError,
  isWorkspaceMutatingToolCall,
  type ToolOperationAdmissionPort,
} from "@lcode/contracts";
import { SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS } from "@lcode/shared/specialist-role-presets";
import type { AgentProfile } from "./profile.js";
import { isTerminalRuntimeTask, type RuntimeTaskRegistry } from "../runtime-task/registry.js";
import { resolveWorkspacePath } from "../tool/path-policy.js";
import { extractApplyPatchPaths } from "../tool/handlers/apply-patch-parser.js";
import type { BashReadonlyRuntimeContext } from "../tool/handlers/bash-git-runtime-safety.js";
import { isRuntimeReadOnlyBashCommand } from "../tool/handlers/bash-semantics.js";
import { projectPathApi } from "../tool/project-routing.js";

export interface WritableScopeConflict {
  conflictingAgentId: string;
  conflictingDescription: string;
  candidatePath: string;
  heldPath: string;
}

const FILE_TARGET_WRITE_TOOLS = new Set<string>(SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS);

// tester 跑测需要保留命令执行权限，不能用 plan 代替文件范围。仅授权明确列出的测试文件，
// 目录名按工作区相对路径判断，避免工作区本身位于 tests 下时放开所有产品文件。
export function resolveTesterFiles(
  profile: AgentProfile | undefined,
  paths: readonly string[] | undefined,
  workspaceRoot: string,
): readonly string[] | undefined {
  if (profile?.source !== "built-in" || profile.name !== "tester") return undefined;
  const api = projectPathApi(workspaceRoot);
  return (paths ?? []).filter((path) => {
    const relative = api.relative(workspaceRoot, path);
    const parts = relative.split(api.sep);
    const file = parts.pop() ?? "";
    if (api.isAbsolute(relative) || parts.includes("..") || !api.extname(file)) return false;
    return (
      parts.some((part) => /^(?:tests?|__tests__|spec|e2e|integration-tests)$/iu.test(part)) ||
      /(?:^test_|[._-](?:test|spec|e2e)\.|Tests?\.)/u.test(file)
    );
  });
}

/** 将子代理声明的 writable_paths 规范为去重绝对路径，保持平台大小写语义。 */
export function normalizeSubagentWritablePaths(
  paths: readonly string[] | undefined,
  workingDirectory: string,
  workspaceRoot: string,
): readonly string[] | undefined {
  if (!paths || paths.length === 0) return undefined;
  const api = projectPathApi(workspaceRoot);
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const resolved = trimTrailingSeparators(
      resolveWorkspacePath({
        inputPath: trimmed,
        operation: "write",
        workingDirectory,
        workspaceRoot,
      }),
      api.sep,
    );
    const key = comparisonKey(resolved, api.sep);
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(resolved);
  }
  return normalized.length > 0 ? normalized : undefined;
}

/** 检测两路径是否相等或存在祖先/子孙包含关系。 */
export function writablePathsOverlap(left: string, right: string, workspaceRoot: string): boolean {
  const api = projectPathApi(workspaceRoot);
  return isSameOrInside(left, right, api.sep) || isSameOrInside(right, left, api.sep);
}

/** 校验候选写范围是否与同分支中其他未终态子代理的写租约重叠。 */
export function findWritableScopeConflict(input: {
  registry: RuntimeTaskRegistry;
  branchGeneration?: number;
  candidatePaths: readonly string[] | undefined;
  workspaceRoot: string;
  excludeTaskId?: string;
}): WritableScopeConflict | undefined {
  const { registry, branchGeneration, candidatePaths, workspaceRoot, excludeTaskId } = input;
  if (!candidatePaths || candidatePaths.length === 0) return undefined;
  for (const task of Object.values(registry.all())) {
    if (task.type !== "local_agent" || isTerminalRuntimeTask(task)) continue;
    if (excludeTaskId && task.taskId === excludeTaskId) continue;
    if (
      branchGeneration !== undefined &&
      task.branchGeneration !== undefined &&
      task.branchGeneration !== branchGeneration
    ) {
      continue;
    }
    const heldPaths = task.writablePaths;
    if (!heldPaths || heldPaths.length === 0) continue;
    for (const candidatePath of candidatePaths) {
      for (const heldPath of heldPaths) {
        if (writablePathsOverlap(candidatePath, heldPath, workspaceRoot)) {
          return {
            conflictingAgentId: task.agentId,
            conflictingDescription: task.description,
            candidatePath,
            heldPath,
          };
        }
      }
    }
  }
  return undefined;
}

/** 校验目标文件是否在允许写范围内。 */
export function isPathWithinWritableScope(
  targetPath: string,
  writablePaths: readonly string[],
  workspaceRoot: string,
): boolean {
  const api = projectPathApi(workspaceRoot);
  const normalizedTarget = trimTrailingSeparators(api.normalize(targetPath), api.sep);
  return writablePaths.some((allowed) => isSameOrInside(normalizedTarget, allowed, api.sep));
}

/**
 * 在共享工作区 RW 锁外层叠加子代理写范围守卫：
 * 越界 Edit/Write/NotebookEdit 在申请锁前立即失败，只读工具完全放行。
 */
export function wrapToolOperationAdmissionWithWriteScope(
  parentAdmission: ToolOperationAdmissionPort | undefined,
  options: {
    agentId: string;
    writablePaths: readonly string[];
    exactFiles?: boolean;
    workspaceRoot: string;
  },
): ToolOperationAdmissionPort {
  return {
    async acquire(input) {
      if (isWorkspaceMutatingToolCall(input) && FILE_TARGET_WRITE_TOOLS.has(input.toolName)) {
        const targets = extractMutatedFilePaths(input.toolName, input.toolInput);
        if (options.exactFiles && targets.length === 0) {
          throw createCoreError(
            CoreErrorType.PermissionDenied,
            "Cannot verify target against writable_paths.",
          );
        }
        const isSemanticPatch =
          input.toolName === "ApplyPatch" &&
          typeof input.toolInput === "object" &&
          input.toolInput !== null &&
          "semantic" in input.toolInput &&
          (input.toolInput as Record<string, unknown>).semantic != null;
        for (const rawTarget of targets) {
          const resolvedTarget = resolveWorkspacePath({
            inputPath: rawTarget,
            operation: "write",
            workingDirectory: isSemanticPatch ? input.workspaceRoot : input.workingDirectory,
            workspaceRoot: input.workspaceRoot,
          });
          const sep = projectPathApi(options.workspaceRoot).sep;
          const allowed = options.exactFiles
            ? options.writablePaths.some(
                (file) => comparisonKey(file, sep) === comparisonKey(resolvedTarget, sep),
              )
            : isPathWithinWritableScope(
                resolvedTarget,
                options.writablePaths,
                options.workspaceRoot,
              );
          if (!allowed) {
            throw createCoreError(
              CoreErrorType.ToolExecutionFailed,
              `Write blocked for subagent ${options.agentId}: "${resolvedTarget}" is outside its declared writable_paths (${options.writablePaths.join(", ")}). Only modify files within your assigned scope or report the needed cross-scope change to the coordinator.`,
              {
                context: {
                  agentId: options.agentId,
                  code: AgentErrorCode.WRITE_SCOPE_CONFLICT,
                  targetPath: resolvedTarget,
                  toolName: input.toolName,
                  writablePaths: [...options.writablePaths],
                },
                recoverable: true,
              },
            );
          }
        }
      }
      if (!parentAdmission) return () => {};
      return parentAdmission.acquire(input);
    },
  };
}

export function formatWritableScopePromptSection(
  writablePaths: readonly string[] | undefined,
): string | undefined {
  if (!writablePaths || writablePaths.length === 0) return undefined;
  return [
    "# Assigned write scope",
    "You hold an exclusive write lease for the following path(s) only:",
    ...writablePaths.map((path) => `- ${path}`),
    "You may read any file in the workspace for context, but restrict all file edits/writes to the paths above. If a change outside this scope is needed, report it to the coordinator instead of editing it directly.",
  ].join("\n");
}

function extractMutatedFilePaths(toolName: string, toolInput: unknown): string[] {
  if (typeof toolInput !== "object" || toolInput === null) return [];
  const record = toolInput as Record<string, unknown>;
  if (toolName === "ApplyPatch" && typeof record.patch === "string") {
    return extractApplyPatchPaths(record.patch);
  }
  if (typeof record.file_path === "string" && record.file_path.trim().length > 0) {
    return [record.file_path];
  }
  if (typeof record.notebook_path === "string" && record.notebook_path.trim().length > 0) {
    return [record.notebook_path];
  }
  return [];
}

function isSameOrInside(candidate: string, ancestor: string, sep: "/" | "\\"): boolean {
  const left = comparisonKey(trimTrailingSeparators(candidate, sep), sep);
  const right = comparisonKey(trimTrailingSeparators(ancestor, sep), sep);
  if (left === right) return true;
  const prefix = right.endsWith(sep) ? right : `${right}${sep}`;
  return left.startsWith(prefix);
}

function comparisonKey(value: string, sep: "/" | "\\"): string {
  return sep === "\\" ? value.toLowerCase() : value;
}

function trimTrailingSeparators(value: string, sep: "/" | "\\"): string {
  // 保留根目录（例如 "/" 或 "E:\\"）本身，不把盘符根裁成 "E:"。
  if (value.length <= 1) return value;
  if (sep === "\\" && /^[a-zA-Z]:\\$/u.test(value)) return value;
  let end = value.length;
  while (end > 1 && value[end - 1] === sep) {
    if (sep === "\\" && end === 3 && value[1] === ":") break;
    end -= 1;
  }
  return value.slice(0, end);
}

/**
 * 只读子运行时（fork 只读子代理 / plan 权限子代理 / 动态工作流只读 actor）的共享准入纵深防线：
 * 在进入底层执行前拦截所有工作区写工具与非只读 Bash/BashBatch 命令，避免权限规则或模式继承缺口导致写盘。
 */
export function wrapToolOperationAdmissionWithReadOnlyGuard(
  base: ToolOperationAdmissionPort | undefined,
  options: { agentId: string; scopeLabel?: string; reasonPrefix?: string },
): ToolOperationAdmissionPort {
  const scopeLabel = options.scopeLabel ?? "read-only subagent";
  const reasonPrefix = options.reasonPrefix ?? "readonly";
  return {
    async acquire(input) {
      if (isWorkspaceMutatingToolCall(input)) {
        throw createCoreError(
          CoreErrorType.PermissionDenied,
          `Mutating tool "${input.toolName}" is blocked in ${scopeLabel} ${options.agentId}. Report needed changes to the parent coordinator.`,
          {
            context: {
              agentId: options.agentId,
              reason: `${reasonPrefix}_blocked`,
              toolName: input.toolName,
            },
            recoverable: true,
          },
        );
      }
      const unsafeCommand = findNonReadOnlyBashCommand(input.toolName, input.toolInput, {
        workingDirectory: input.workingDirectory,
        workspaceRoot: input.workspaceRoot,
      });
      if (unsafeCommand !== undefined) {
        throw createCoreError(
          CoreErrorType.PermissionDenied,
          `Non-read-only Bash command is blocked in ${scopeLabel} ${options.agentId}: "${unsafeCommand.slice(0, 120)}". Use strictly read-only inspection commands only.`,
          {
            context: {
              agentId: options.agentId,
              reason: `${reasonPrefix}_bash_blocked`,
              toolName: input.toolName,
            },
            recoverable: true,
          },
        );
      }
      if (!base) return () => {};
      return base.acquire(input);
    },
  };
}

function findNonReadOnlyBashCommand(
  toolName: string,
  toolInput: unknown,
  context: BashReadonlyRuntimeContext,
): string | undefined {
  if (typeof toolInput !== "object" || toolInput === null) return undefined;
  const record = toolInput as Record<string, unknown>;
  if (toolName === "Bash") {
    const cmd = typeof record.command === "string" ? record.command : "";
    if (cmd.trim().length > 0 && !isRuntimeReadOnlyBashCommand(cmd, context)) {
      return cmd;
    }
    return undefined;
  }
  if (toolName === "BashBatch") {
    const items = Array.isArray(record.tasks)
      ? record.tasks
      : Array.isArray(record.commands)
        ? record.commands
        : [];
    for (const item of items) {
      const cmd =
        typeof item === "string"
          ? item
          : typeof item === "object" &&
              item !== null &&
              typeof (item as { command?: unknown }).command === "string"
            ? (item as { command: string }).command
            : "";
      if (cmd.trim().length > 0 && !isRuntimeReadOnlyBashCommand(cmd, context)) {
        return cmd;
      }
    }
  }
  return undefined;
}
