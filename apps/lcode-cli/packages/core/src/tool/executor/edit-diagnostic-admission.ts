import { HookEventName } from "@lcode/contracts";
import { lspToolEntry } from "../handlers/lsp.js";
import { readToolEntry } from "../handlers/read.js";
import { projectPathApi } from "../project-routing.js";
import type { ToolExecutionContext } from "../types.js";
import { targetsMemoryFile } from "./memory-file-permission.js";
import { resolveRuntimePermissionContext } from "./permission-capability.js";
import { evaluateCurrentToolPermission } from "./permission-mode-recheck.js";
import { loadProjectPermissionRuleset } from "./permission-rules-persistence.js";
import type { ToolExecuteOptions, ToolExecutorDeps } from "./types.js";
import { validateInput } from "./validation.js";

export interface DiagnosticCall {
  context: ToolExecutionContext;
  deps: ToolExecutorDeps;
  options?: ToolExecuteOptions;
  toolName: string;
  executionInput: Record<string, unknown>;
}

function sameMember(deps: ToolExecutorDeps, name: string, filePath: string) {
  const selected = deps.directoryInstructionTarget;
  const scope = deps.resolveProjectToolScope?.(name, {
    file_path: filePath,
    projectMemberId: selected?.memberId,
  });
  if (!selected) return !scope;
  const target = scope?.directoryInstructionTarget;
  // 不能因写入路径可达就回退到源端的语言服务，尤其是跨设备同名目录。
  return (
    target &&
    target.memberId === selected.memberId &&
    target.bindingId === selected.bindingId &&
    target.workspaceIdentity === selected.workspaceIdentity &&
    target.memberRoot === selected.memberRoot &&
    target.memberRoot === deps.getWorkspaceRoot() &&
    (!scope.fileSystemPort || scope.fileSystemPort === deps.fileSystemPort) &&
    (!target.inspect || !!scope.lspPort)
  );
}

export async function admitEditDiagnostics(
  call: DiagnosticCall,
  filePath: string,
  signal: AbortSignal,
) {
  const { context, deps, options, toolName, executionInput } = call;
  const { workspaceRoot, workingDirectory, memoryRoot, lspPort } = context;
  const api = projectPathApi(workspaceRoot);
  const relative = api.relative(workspaceRoot, filePath);
  if (
    !relative ||
    api.isAbsolute(relative) ||
    relative === ".." ||
    relative.startsWith(`..${api.sep}`) ||
    targetsMemoryFile({ toolName, executionInput, workingDirectory, workspaceRoot, memoryRoot })
  )
    return "skip";
  const projectRules = await loadProjectPermissionRuleset(deps);
  signal.throwIfAborted();
  if (
    deps.getWorkspaceRoot() !== workspaceRoot ||
    deps.getWorkingDirectory() !== workingDirectory ||
    !lspPort ||
    lspPort.availableFor?.(workspaceRoot) === false
  )
    return "skip";
  const paths = new Set([filePath, relative, api.relative(workingDirectory, filePath)]);
  if (typeof executionInput.file_path === "string") paths.add(executionInput.file_path);
  for (const path of paths) paths.add(path.replaceAll("\\", "/"));
  // yolo 的普通工具分支会在显式拒绝规则之前短路；隐式读取必须也满足普通读取策略。
  const checked = deps.getMode() === "yolo" ? { ...deps, getMode: () => "build" as const } : deps;
  let ask = false;
  for (const builtin of [readToolEntry, lspToolEntry]) {
    const name = builtin.metadata.name;
    const entry = deps.registry.get(name);
    if (
      !entry ||
      entry.handler !== builtin.handler ||
      entry.metadata.providerVisible === false ||
      options?.capabilityRequest?.admit(name) ||
      !sameMember(deps, name, filePath)
    )
      return "skip";
    for (const file_path of paths) {
      const input = name === "LSP" ? { file_path, operation: "diagnostics" } : { file_path };
      if (validateInput(input, entry)) return "skip";
      const { decision } = evaluateCurrentToolPermission({
        deps: checked,
        entry,
        toolCall: { name, id: context.toolCallId, input },
        executionInput: input,
        projectRules,
        rulePolicy: entry.resolvePermissionRulePolicy?.(
          input,
          resolveRuntimePermissionContext(deps),
        ),
        preToolHookResult: { additionalContexts: [] },
      });
      if (decision.decision === "deny") return "skip";
      if (decision.decision !== "allow") ask = true;
    }
  }
  // 不为隐式读取执行用户脚本，也不能绕开可能拒绝或改写输入的脚本。
  if (ask || (deps.hookRunner && deps.hookRunner.hasHooksFor?.(HookEventName.PreToolUse) !== false))
    return "explicit";
  return "allow";
}
