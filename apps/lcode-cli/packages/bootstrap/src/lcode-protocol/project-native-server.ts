import { createLiveUserLsp, type UserLspManager } from "@lcode/adapters/lsp";
import { createLspLifecycleLogger } from "../app/lsp-logging.js";
import { withLspInvalidation } from "../app/lsp-execution.js";
import { z } from "zod";
import { createGitCredentialExecutionPort } from "../app/git-credential-execution.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import {
  gitCredentialResultSchema,
  lcodeProtocolMethods,
  lcodeWorkspaceRefSchema,
  type LCodeWorkspaceRef,
  type GitCredentialRequest,
  type GitCredentialResult,
} from "@lcode/shared";
import { DaemonExecutionAdapter, type ExecdLeasePool } from "@lcode/adapters/exec";
import { createNodeFileSystemAdapter } from "@lcode/adapters/fs";
import {
  projectNativeRequestSchema,
  lspQuerySchema,
  lspResultSchema,
  lspCapabilitiesSchema,
  directoryInstructionTargetSchema,
  encodeProjectNativeValue,
  decodeProjectNativeValue,
} from "@lcode/shared";
import { inspectDirectoryInstructions } from "@lcode/shared/node";
import type { ExecutionPort, FileSystemPort, LspConnectionObserver } from "@lcode/contracts";

const fsMethods = new Set([
  "createDirectory",
  "stat",
  "readTextFile",
  "readBinaryFile",
  "readTextFileRange",
  "inspectInstructions",
  "writeTextFile",
  "removeFile",
  "listDirectory",
  "searchFiles",
  "searchText",
]);
const execMethods = new Set([
  "run",
  "runBashWithBackgroundLifecycle",
  "runBatch",
  "extractOutline",
  "searchSymbols",
  "vfsGlob",
  "vfsGrep",
  "getDaemonStats",
  "invalidatePaths",
  "start",
  "getBackgroundTask",
  "waitForBackgroundTask",
  "readBackgroundBashOutput",
  "cancelBackgroundTask",
]);

/** 目标 Agent 的资源端口；不创建会话、模型、输入队列或第二个 runtime。 */
export class ProjectNativeServer {
  static forProtocol(
    requestClient: LCodeProtocolAgentServerContext["requestClient"],
    env?: NodeJS.ProcessEnv,
    onLspConnection?: LspConnectionObserver,
    options?: {
      execdLeasePool?: ExecdLeasePool;
      onIdleOwnerEvicted?: () => void;
      logger?: LCodeProtocolAgentServerContext["logger"];
    },
  ) {
    const onLifecycleEvent = createLspLifecycleLogger(options?.logger);
    const warn = options?.logger
      ? (message: string) => options.logger?.warn(message, { event: "lsp.config.invalid" })
      : undefined;
    return new ProjectNativeServer(
      (workspace, sessionId, request) =>
        requestClient(
          lcodeProtocolMethods.gitCredential,
          { workspace, sessionId, ...request },
          gitCredentialResultSchema,
        ),
      async () => createLiveUserLsp({ env, onLspConnection, onLifecycleEvent, warn }),
      options,
    );
  }

  private closed = false;
  private readonly retiredOwners = new Set<string>();
  private readonly owners = new Map<
    string,
    {
      lsp?: Promise<UserLspManager | undefined>;
      manager?: UserLspManager;
      cleanup?: Promise<void>;
      fs: FileSystemPort;
      exec: ExecutionPort;
      hasUnsettledExecTasks: () => boolean;
      calls: Map<string, AbortController>;
    }
  >();
  constructor(
    private readonly resolveGitCredential?: (
      workspace: LCodeWorkspaceRef,
      ownerId: string,
      request: Omit<GitCredentialRequest, "workspace" | "sessionId">,
    ) => Promise<GitCredentialResult>,
    private readonly loadLsp: () => Promise<UserLspManager | undefined> = async () =>
      createLiveUserLsp(),
    private readonly lifecycleOptions?: {
      execdLeasePool?: ExecdLeasePool;
      onIdleOwnerEvicted?: () => void;
    },
  ) {}
  async call(input: unknown) {
    const envelope = z
      .strictObject({ request: projectNativeRequestSchema, workspace: lcodeWorkspaceRefSchema })
      .parse(input);
    const { request, workspace } = envelope;
    const { operation, ownerId, callId } = request;
    // 关闭后迟到的已准入 RPC 也不能重新创建资源；清理与取消保持幂等。
    if (this.closed) {
      if (["close", "cancelCall"].includes(operation.method)) return null;
      throw new Error("Project native resources are closing");
    }
    let owner = this.owners.get(ownerId);
    if (operation.method === "cancelCall") {
      owner?.calls.get(callId)?.abort();
      return null;
    }
    if (operation.method === "close") {
      // 同一 owner 的关闭可能早于迟到的查询到达。只保留 ID，防止它重新分配端口。
      this.retiredOwners.add(ownerId);
      await this.closeOwner(ownerId);
      return null;
    }
    if (this.retiredOwners.has(ownerId)) throw new Error("Project native resource owner is closed");
    if (operation.port === "execution" && operation.method === "supportsConfirmedBatch")
      return true;
    if (!owner) {
      const calls = new Map<string, AbortController>();
      const execution = new DaemonExecutionAdapter({
        execdLeasePool: this.lifecycleOptions?.execdLeasePool,
        isLifecycleProtected: () => calls.size > 0,
        ownerId,
        ownerKind: "project-native",
        workspaceIdentity: workspace.workspaceIdentity,
        workspaceRoot: workspace.workspacePath,
      });
      const baseExec = withLspInvalidation(execution, () =>
        this.owners.get(ownerId)?.manager?.invalidate(),
      );
      owner = {
        fs: createNodeFileSystemAdapter({
          onPathsMutated: (paths) => baseExec.invalidatePaths?.(paths),
          nativeSearch: baseExec,
        }),
        exec: this.resolveGitCredential
          ? createGitCredentialExecutionPort(baseExec, (credential) =>
              this.resolveGitCredential!(workspace, ownerId, credential),
            )
          : baseExec,
        hasUnsettledExecTasks: () => execution.hasUnsettledBackgroundTasks(),
        calls,
      };
      this.owners.set(ownerId, owner);
    }
    const allowed = operation.port === "filesystem" ? fsMethods : execMethods;
    if (operation.port !== "lsp" && !allowed.has(operation.method))
      throw new Error("Unsupported project native operation");
    const args = operation.args.map(decodeProjectNativeValue);
    const payload = args[0];
    if (
      operation.port === "filesystem" &&
      (!payload ||
        typeof payload !== "object" ||
        !("path" in payload) ||
        typeof payload.path !== "string")
    )
      throw new Error("Invalid native filesystem request");
    if (
      operation.port === "execution" &&
      ["run", "start", "runBashWithBackgroundLifecycle"].includes(operation.method) &&
      (!payload || typeof payload !== "object" || !("command" in payload))
    )
      throw new Error("Invalid native execution request");
    if (
      operation.port === "execution" &&
      operation.method === "runBatch" &&
      (!payload ||
        typeof payload !== "object" ||
        !("jobs" in payload) ||
        !Array.isArray((payload as { jobs?: unknown }).jobs))
    )
      throw new Error("Invalid native batch request");
    if (
      operation.port === "execution" &&
      ["extractOutline", "searchSymbols", "vfsGlob", "vfsGrep"].includes(operation.method) &&
      (!payload ||
        typeof payload !== "object" ||
        !("path" in payload) ||
        typeof (payload as { path?: unknown }).path !== "string")
    )
      throw new Error(`Invalid native ${operation.method} request`);
    if (
      operation.port === "execution" &&
      operation.method === "invalidatePaths" &&
      !Array.isArray(payload)
    )
      throw new Error("Invalid native invalidatePaths request");
    const controller = new AbortController();
    if (owner.calls.has(callId)) throw new Error("Duplicate native call id");
    owner.calls.set(callId, controller);
    try {
      if (operation.port === "lsp") {
        const manager = await (owner.lsp ??= this.loadLsp());
        controller.signal.throwIfAborted();
        owner.manager = manager;
        if (operation.method === "capabilities") {
          // 同一 owner 的首个探测可能发生在启用前，不能把当时的空结果当作永久授权快照。
          await manager?.refresh?.();
          controller.signal.throwIfAborted();
          return encodeProjectNativeValue(
            lspCapabilitiesSchema.parse({
              version: 1,
              extensions: manager?.extensionsFor(workspace.workspacePath) ?? [],
            }),
          );
        }
        if (!manager)
          throw Object.assign(new Error("LSP unavailable on target"), { code: "unavailable" });
        const query = lspQuerySchema.parse(payload);
        const result = await manager.query(
          {
            ...query,
            workspaceRoot: workspace.workspacePath,
            workspaceIdentity: workspace.workspaceIdentity,
            remoteSessionId: workspace.remoteSessionId,
          },
          { signal: controller.signal },
        );
        controller.signal.throwIfAborted();
        const response = lspResultSchema.parse(result);
        // v1 的四个导航操作严格校验字段和原因枚举，只有新调用方才请求文档摘要。
        if (
          !query.includeSourceHash &&
          ["hover", "findReferences", "goToDefinition", "goToImplementation"].includes(
            query.operation,
          )
        ) {
          delete response.sourceHash;
          if (response.reasons) {
            response.reasons = [
              ...new Set(
                response.reasons.map((reason) => {
                  if (reason === "request_limit") return "location_limit";
                  if (reason === "rust_workspace_incomplete") return "scope_filtered";
                  return reason;
                }),
              ),
            ];
          }
        }
        return encodeProjectNativeValue(response);
      }
      if (operation.port === "filesystem" && operation.method === "inspectInstructions") {
        const { path } = directoryInstructionTargetSchema.parse(payload);
        return encodeProjectNativeValue(
          await inspectDirectoryInstructions(path, workspace.workspacePath, controller.signal),
        );
      }
      const port = operation.port === "filesystem" ? owner.fs : owner.exec;
      const method = (port as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[
        operation.method
      ];
      const confirmedBatch =
        operation.method === "runBatch" &&
        payload &&
        typeof payload === "object" &&
        "confirmDispatch" in payload &&
        payload.confirmDispatch === true;
      if (confirmedBatch) {
        const { confirmDispatch: _wireOnly, ...batchRequest } = payload;
        args[0] = batchRequest;
      }
      if (!method && confirmedBatch) return { batchNotDispatched: true };
      if (!method) throw new Error("Native operation unavailable on target Agent");
      // signal 属于目标执行资源；不能把源设备的 AbortSignal 作为 JSON 对象传给适配器。
      if (operation.method === "runBashWithBackgroundLifecycle")
        args[2] = { signal: controller.signal };
      else if (operation.method === "getDaemonStats") args[0] = { signal: controller.signal };
      else if (
        [
          "run",
          "start",
          "runBatch",
          "extractOutline",
          "searchSymbols",
          "vfsGlob",
          "vfsGrep",
          "waitForBackgroundTask",
        ].includes(operation.method) ||
        operation.port === "filesystem"
      )
        args[1] = { signal: controller.signal };
      const value = await method.apply(port, args);
      if (confirmedBatch && value === undefined) return { batchNotDispatched: true };
      return encodeProjectNativeValue(value);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (operation.port === "lsp") {
        const code =
          "code" in failure &&
          typeof failure.code === "string" &&
          /^[a-z_]{1,48}$/.test(failure.code)
            ? failure.code
            : "protocol_error";
        return { $nativeFailure: true, code, message: "Target LSP " + code };
      }
      return encodeProjectNativeValue({
        $nativeFailure: true,
        name: failure.name,
        message: failure.message,
        ...Object.fromEntries(Object.entries(failure)),
      });
    } finally {
      owner.calls.delete(callId);
    }
  }
  private closeOwner(id: string) {
    const owner = this.owners.get(id);
    if (!owner) return;
    if (owner.cleanup) return owner.cleanup;
    for (const controller of owner.calls.values()) controller.abort();
    // 同一目标上的多个成员会并发释放相同 owner，所有调用共享一次清理并保留失败重试。
    owner.cleanup = Promise.allSettled([
      Promise.resolve().then(() => owner.exec.close?.()),
      owner.lsp?.then((manager) => manager?.close()),
    ]).then((results) => {
      const failure = results.find((result) => result.status === "rejected");
      if (failure) {
        owner.cleanup = undefined;
        throw failure.reason;
      }
      this.owners.delete(id);
    });
    return owner.cleanup;
  }

  hasLiveOwners(): boolean {
    return this.owners.size > 0;
  }

  hasActiveWork(): boolean {
    for (const owner of this.owners.values()) {
      if (owner.calls.size > 0 || owner.cleanup !== undefined || owner.hasUnsettledExecTasks()) {
        return true;
      }
    }
    return false;
  }

  async evictIdleOwners(): Promise<void> {
    if (this.closed) return;
    const cleanups: Promise<unknown>[] = [];
    for (const [id, owner] of this.owners) {
      if (owner.calls.size > 0 || owner.cleanup !== undefined || owner.hasUnsettledExecTasks())
        continue;
      // 软空闲驱逐不记入 retiredOwners，允许活跃源会话后续按需透明重建。
      const pending = this.closeOwner(id);
      if (pending) cleanups.push(pending.then(() => this.lifecycleOptions?.onIdleOwnerEvicted?.()));
    }
    if (cleanups.length > 0) await Promise.allSettled(cleanups);
  }

  async refreshLsp(): Promise<void> {
    if (this.closed) return;
    await Promise.allSettled([...this.owners.values()].map((owner) => owner.manager?.refresh?.()));
  }

  async close(): Promise<void> {
    this.closed = true;
    const outcomes = await Promise.allSettled(
      [...this.owners.keys()].map((id) => this.closeOwner(id)),
    );
    // 失败的资源仍由原 owner 持有，shutdown 重试不能因为提前清空 Map 而漏掉它。
    const failures = outcomes.filter((outcome) => outcome.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        failures.map((failure) => failure.reason),
        "Project native resource cleanup failed",
      );
  }
}
