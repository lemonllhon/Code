import { posix, win32 } from "node:path";
import {
  lspCapabilitiesSchema,
  lspResultSchema,
  gitAccountOperationResultSchema,
  decodeProjectNativeValue,
  directoryInstructionSchema,
  encodeProjectNativeValue,
  replaceRemoteWorkspaceIdentityPath,
  type ProjectContextSnapshot,
  type ProjectNativeOperation,
} from "@lcode/shared";
import { unknownExecutionResult, type ExecutionPort, type FileSystemPort } from "@lcode/contracts";
import type { AgentRuntimeDeps } from "../runtime/types.js";
import { workspaceReadState } from "./read-file-state.js";
import type { ReadFileStateMap } from "./types.js";
import type { ToolExecutorDeps } from "./executor/types.js";

export const PROJECT_NATIVE_TOOLS = new Set([
  "Read",
  "Outline",
  "LSP",
  "Write",
  "Edit",
  "Glob",
  "Grep",
  "Bash",
  "BashBatch",
  "Git",
]);
export const projectPathApi = (path: string) =>
  /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? win32 : posix;
const environmentKey = (member: { workspaceIdentity?: string }) =>
  member.workspaceIdentity
    ? replaceRemoteWorkspaceIdentityPath(member.workspaceIdentity, "/")
    : "local";

export function selectProjectToolMember(
  snapshot: ProjectContextSnapshot,
  input: Record<string, unknown>,
) {
  const explicit = input.projectMemberId;
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== "string") throw new Error("projectMemberId must be a member ID");
    const member = snapshot.members.find((candidate) => candidate.memberId === explicit);
    if (!member) throw new Error("Target folder is outside the accepted project scope");
    return member;
  }
  const path = [input.file_path, input.path, input.cwd].find(
    (value) => typeof value === "string",
  ) as string | undefined;
  if (path && projectPathApi(path).isAbsolute(path)) {
    const matches = snapshot.members.filter((member) => {
      const api = projectPathApi(member.workspacePath);
      if (api !== projectPathApi(path)) return false;
      const child = api.relative(member.workspacePath, path);
      return !api.isAbsolute(child) && child !== ".." && !child.startsWith(`..${api.sep}`);
    });
    if (new Set(matches.map(environmentKey)).size > 1)
      throw new Error("Ambiguous target path on multiple devices; specify projectMemberId");
    if (matches.length)
      return matches.sort((a, b) => b.workspacePath.length - a.workspacePath.length)[0]!;
  }
  const primary = snapshot.members.find(
    (member) =>
      member.workspacePath === snapshot.execution.workspacePath &&
      (member.workspaceIdentity ?? "") === (snapshot.execution.workspaceIdentity ?? ""),
  );
  if (!primary) throw new Error("Accepted primary folder is unavailable");
  return primary;
}

/** 每个端口对象仅绑定不可变 capability；并发工具和后台任务不能读取后来切换的主要目录。 */
export function createProjectToolRouting(options: {
  ownerId: string;
  call: NonNullable<AgentRuntimeDeps["projectNativeCall"]>;
  snapshot(): ProjectContextSnapshot | undefined;
  baseExecution?: ExecutionPort;
  readStates?: Map<string, ReadFileStateMap>;
}) {
  const readStates = options.readStates ?? new Map<string, ReadFileStateMap>();
  let activeSnapshot: ProjectContextSnapshot | undefined;
  const targets = new Map<
    string,
    {
      lsp: NonNullable<ToolExecutorDeps["lspPort"]>;
      probeLsp(signal: AbortSignal): Promise<boolean>;
      filesystem: FileSystemPort;
      execution: ExecutionPort;
      cwd: string;
      inspectInstructions(
        path: string,
        signal?: AbortSignal,
      ): Promise<import("@lcode/shared").DirectoryInstruction>;
    }
  >();
  const tasks = new Map<string, ExecutionPort>();
  const target = (member: ProjectContextSnapshot["members"][number]) => {
    const routeToken = member.routeToken;
    if (!routeToken)
      throw new Error(
        "Target device routing capability is unavailable; reconnect and retry this input",
      );
    let existing = targets.get(routeToken);
    if (existing) return existing;
    const invoke = async (
      port: ProjectNativeOperation["port"],
      method: ProjectNativeOperation["method"],
      args: unknown[],
      signal?: AbortSignal,
    ) => {
      signal?.throwIfAborted();
      const request = {
        routeToken,
        ownerId: options.ownerId,
        callId: crypto.randomUUID(),
        operation: { port, method, args: args.map(encodeProjectNativeValue) },
      };
      const cancellation = port === "lsp" && signal ? Promise.withResolvers<never>() : undefined;
      const abort = () => {
        cancellation?.reject(signal?.reason);
        void options
          .call({ ...request, operation: { port: "execution", method: "cancelCall", args: [] } })
          .catch(() => undefined);
      };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const startedAt = new Date();
        let value: unknown;
        try {
          const response = options.call(request);
          value = decodeProjectNativeValue(
            await (cancellation ? Promise.race([response, cancellation.promise]) : response),
          );
        } catch (cause) {
          // 路由请求已经交给传输层，失联不能证明目标进程未执行。
          if (port === "execution" && method === "runBatch") {
            throw Object.assign(
              new Error(
                `outcome_unknown (${request.callId}): Remote batch completion could not be confirmed.`,
                { cause },
              ),
              { code: "outcome_unknown" },
            );
          }
          if (
            port !== "execution" ||
            (method !== "run" && method !== "runBashWithBackgroundLifecycle")
          )
            throw cause;
          const result = unknownExecutionResult(request.callId, startedAt);
          return method === "run" ? result : { kind: "foreground", result };
        }
        if (value && typeof value === "object" && "$nativeFailure" in value)
          throw Object.assign(new Error(String((value as { message?: unknown }).message)), value);
        return value;
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    };
    const filesystem = new Proxy({} as FileSystemPort, {
      get: (_object, name: string) => (request: unknown, opts?: { signal?: AbortSignal }) =>
        invoke("filesystem", name as ProjectNativeOperation["method"], [request], opts?.signal),
    });
    const execution = new Proxy({} as ExecutionPort, {
      get:
        (_object, name: string) =>
        async (...args: unknown[]) => {
          const optionIndex =
            name === "getDaemonStats" ? 0 : name === "runBashWithBackgroundLifecycle" ? 2 : 1;
          const signal = (args[optionIndex] as { signal?: AbortSignal } | undefined)?.signal;
          if (["run", "start", "runBashWithBackgroundLifecycle"].includes(name)) {
            const request = { ...(args[0] as Record<string, unknown>) };
            // 源设备 Shell 路径和 prelude 不能传播到另一平台；目标 Agent 自行选择和校验 Shell。
            if (request.command && typeof request.command === "object") {
              const command = { ...request.command } as Record<string, unknown>;
              delete command.shellOverride;
              request.command = command;
            }
            delete request.bashPrelude;
            args[0] = request;
          } else if (name === "runBatch" && args[0] && typeof args[0] === "object") {
            // 旧目标的 undefined 可能来自派发后断连。在同一目标先做只读探测，旧版本不会收到这次批次。
            const supported = await invoke("execution", "supportsConfirmedBatch", [], signal).catch(
              () => false,
            );
            signal?.throwIfAborted();
            if (supported !== true)
              throw Object.assign(
                new Error(
                  "Remote execution agent must support confirmed batch outcomes; upgrade or reconnect the target.",
                ),
                { code: "batch_preflight_failed" },
              );
            const batchRequest = { ...(args[0] as Record<string, unknown>) };
            delete batchRequest.shellProgram;
            delete batchRequest.shellDialect;
            args[0] = { ...batchRequest, confirmDispatch: true };
          }
          if (args.length > optionIndex && name !== "readBackgroundBashOutput")
            args.splice(optionIndex);
          const result = await invoke(
            "execution",
            name as ProjectNativeOperation["method"],
            args,
            signal,
          );
          if (name === "runBatch" && (result === null || result === undefined)) {
            throw new Error("outcome_unknown: Remote batch ended without a confirmed disposition.");
          }
          if (
            name === "runBatch" &&
            result &&
            typeof result === "object" &&
            "batchNotDispatched" in result &&
            result.batchNotDispatched === true
          )
            return undefined;
          if (result && typeof result === "object") {
            const record = result as Record<string, unknown>;
            const id =
              record.taskId ??
              (record.task && typeof record.task === "object"
                ? (record.task as Record<string, unknown>).taskId
                : undefined);
            if (typeof id === "string") tasks.set(id, execution);
          }
          return result;
        },
    });
    existing = {
      lsp: {
        async query({ operation, filePath, position, includeSourceHash, query: q, symbolName }, opts) {
          // 无版本的旧导航响应只能表达过滤，Rust 单查也需要保留工程加载告警。
          const revisioned = includeSourceHash || filePath.toLowerCase().endsWith(".rs");
          const query = {
            operation,
            filePath,
            position,
            ...(revisioned ? { includeSourceHash: true } : {}),
            ...(q ? { query: q } : {}),
            ...(symbolName ? { symbolName } : {}),
          };
          const value = await invoke("lsp", "query", [query], opts?.signal);
          opts?.signal?.throwIfAborted();
          const parsed = lspResultSchema.safeParse(value);
          if (!parsed.success)
            throw Object.assign(new Error("Target language service unavailable"), {
              code: "unavailable",
            });
          return parsed.data;
        },
      },
      async probeLsp(signal) {
        // 同一路由可跨轮复用，但目标设备的授权可在轮次间撤销。
        const result = lspCapabilitiesSchema.parse(await invoke("lsp", "capabilities", [], signal));
        return result.extensions.length > 0;
      },
      filesystem,
      execution,
      cwd: member.workspacePath,
      inspectInstructions: async (path, signal) =>
        directoryInstructionSchema.parse(
          await invoke("filesystem", "inspectInstructions", [{ path }], signal),
        ),
    };
    targets.set(routeToken, existing);
    return existing;
  };
  const backgroundExecution = new Proxy(options.baseExecution ?? ({} as ExecutionPort), {
    get: (base, name: keyof ExecutionPort) => {
      if (
        [
          "getBackgroundTask",
          "waitForBackgroundTask",
          "readBackgroundBashOutput",
          "cancelBackgroundTask",
        ].includes(name)
      )
        return (taskId: string, ...args: unknown[]) => {
          const owner = tasks.get(taskId) ?? base;
          const method = owner[name] as ((...args: unknown[]) => unknown) | undefined;
          if (!method) throw new Error("Background task owner unavailable");
          return method.call(owner, taskId, ...args);
        };
      const value = base[name];
      return typeof value === "function" ? value.bind(base) : value;
    },
  });
  return {
    backgroundExecution,
    async probeLsp(snapshot: ProjectContextSnapshot, signal: AbortSignal) {
      const budget = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      const probes = snapshot.members
        .filter((member) => member.routeToken)
        .map(async (member) => target(member).probeLsp(budget));
      const results = await Promise.allSettled(probes);
      signal.throwIfAborted();
      return results.some((result) => result.status === "fulfilled" && result.value);
    },
    resolve(
      toolName: string,
      input: Record<string, unknown>,
    ): Partial<ToolExecutorDeps> | undefined {
      const snapshot = options.snapshot();
      if (!snapshot || !PROJECT_NATIVE_TOOLS.has(toolName)) return undefined;
      if (activeSnapshot !== snapshot) {
        activeSnapshot = snapshot;
        // 每轮 admission 的默认目录重新来自主要成员；上一轮的 cd 不能替代新轮固定的执行位置。
        for (const member of snapshot.members) {
          const previous = member.routeToken ? targets.get(member.routeToken) : undefined;
          if (previous) previous.cwd = member.workspacePath;
        }
      }
      const member = selectProjectToolMember(snapshot, input);
      const directoryInstructionTarget = {
        memberRoot: member.workspacePath,
        workspaceIdentity: member.workspaceIdentity,
        memberId: member.memberId,
        bindingId: member.bindingId,
        label: member.label,
      };
      const readFileState = workspaceReadState(
        readStates,
        member.workspaceIdentity?.trim() || member.workspacePath,
      );
      if (!member.routeToken) {
        if (
          new Set([environmentKey(snapshot.origin), ...snapshot.members.map(environmentKey)]).size >
          1
        )
          throw new Error("Mixed device routing capability unavailable");
        if (toolName === "LSP" && snapshot.members.some((candidate) => candidate.routeToken))
          throw new Error("Missing target LSP routing capability");
        const primary = member.workspacePath === snapshot.execution.workspacePath;
        return primary
          ? {
              ...(toolName === "LSP" ? { getWorkspaceRoot: () => member.workspacePath } : {}),
              directoryInstructionTarget,
              readFileState,
              workspaceIdentity: member.workspaceIdentity,
            }
          : {
              directoryInstructionTarget,
              readFileState,
              workspaceIdentity: member.workspaceIdentity,
              getWorkingDirectory: () => member.workspacePath,
              getWorkspaceRoot: () => member.workspacePath,
              setWorkingDirectory: undefined,
            };
      }
      const ports = target(member);
      const selectedCwd = ports.cwd;
      return {
        directoryInstructionTarget: {
          ...directoryInstructionTarget,
          inspect: ports.inspectInstructions,
        },
        lspPort: {
          async query(request, opts) {
            const value = await ports.lsp.query(request, opts);
            if (options.snapshot() !== snapshot) throw new Error("Stale project LSP reply");
            return value;
          },
        },
        fileSystemPort: ports.filesystem,
        executionPort: ports.execution,
        readFileState,
        workspaceIdentity: member.workspaceIdentity,
        remoteSessionId: undefined,
        embeddedSearchBackend: undefined,
        nativeSearchEnhancementsEnabled: false,
        getWorkingDirectory: () => selectedCwd,
        getWorkspaceRoot: () => member.workspacePath,
        setWorkingDirectory: (cwd) => {
          if (activeSnapshot === snapshot) ports.cwd = cwd;
        },
        getBashShellSelection: () => undefined,
        bashShellSelection: undefined,
        resolveProjectGitAccount: async (operation) =>
          gitAccountOperationResultSchema.parse(
            decodeProjectNativeValue(
              await options.call({
                routeToken: member.routeToken!,
                ownerId: options.ownerId,
                callId: crypto.randomUUID(),
                operation: {
                  port: "gitAccount",
                  method: "resolve",
                  args: [encodeProjectNativeValue(operation)],
                },
              }),
            ),
          ),
      };
    },
  };
}
