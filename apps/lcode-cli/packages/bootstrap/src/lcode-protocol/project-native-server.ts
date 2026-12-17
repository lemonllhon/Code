import { createLiveUserLsp, type UserLspManager } from "@lcode/adapters/lsp";
import { createLspLifecycleLogger } from "../app/lsp-logging.js";
import { createLspWriteActivity, withLspInvalidation } from "../app/lsp-execution.js";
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
  directoryInstructionTargetSchema,
  encodeProjectNativeValue,
  decodeProjectNativeValue,
} from "@lcode/shared";
import { inspectDirectoryInstructions } from "@lcode/shared/node";
import type { ExecutionPort, FileSystemPort, LspConnectionObserver } from "@lcode/contracts";
import {
  handleProjectNativeLspCall,
  ProjectNativeLspScanLeaseStore,
} from "./project-native-lsp.js";

const fsMethods = new Set([
  "createDirectory",
  "stat",
  "realpath",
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
      async (hasActiveWrites) =>
        createLiveUserLsp({ env, onLspConnection, onLifecycleEvent, warn, hasActiveWrites }),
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
      hasActiveWrites: (root: string) => boolean;
      calls: Map<string, AbortController>;
      scanLeases: ProjectNativeLspScanLeaseStore;
    }
  >();
  constructor(
    private readonly resolveGitCredential?: (
      workspace: LCodeWorkspaceRef,
      ownerId: string,
      request: Omit<GitCredentialRequest, "workspace" | "sessionId">,
    ) => Promise<GitCredentialResult>,
    private readonly loadLsp: (
      hasActiveWrites: (root: string) => boolean,
    ) => Promise<UserLspManager | undefined> = async (hasActiveWrites) =>
      createLiveUserLsp({ hasActiveWrites }),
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
      const writes = createLspWriteActivity();
      const baseExec = withLspInvalidation(
        execution,
        (reason, root) => this.owners.get(ownerId)?.manager?.invalidate(root, reason),
        (paths) => {
          const manager = this.owners.get(ownerId)?.manager;
          if (manager?.notifyFilesChanged) manager.notifyFilesChanged(paths);
          else manager?.invalidate();
        },
        writes,
      );
      owner = {
        hasActiveWrites: writes.hasActiveWrites,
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
        scanLeases: new ProjectNativeLspScanLeaseStore(),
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
        const manager = await (owner.lsp ??= this.loadLsp(owner.hasActiveWrites));
        controller.signal.throwIfAborted();
        owner.manager = manager;
        return await handleProjectNativeLspCall({
          method: operation.method,
          payload,
          workspace,
          manager,
          signal: controller.signal,
          scanLeases: owner.scanLeases,
        });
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
    owner.scanLeases.releaseAll();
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
    await Promise.allSettled(
      [...this.owners.values()].map((owner) =>
        owner.manager
          ? owner.manager.refresh?.()
          : owner.lsp?.then((manager) => manager?.refresh?.()),
      ),
    );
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
