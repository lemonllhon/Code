import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { managedAgyPath, releaseManagedAgyLocks } from "./agy-cli-install.mjs";
import type { PendingCall, WorkerMessage } from "./transport-types.js";
import type { AuthDriverContext, AuthGrant, AuthDriverNetworkOptions } from "../driver.js";
import { PLUGIN_WORKER_SOURCE } from "./worker-source.js";

import { PluginRefreshOwnership } from "./refresh-ownership.js";
import { PluginChildOwner } from "./child-owner.js";
import { WorkerStderrTail } from "./worker-stderr-tail.js";
import { validToolContinuation, type ToolContinuationFact } from "./tool-continuation.js";
import {
  providerAuthorizationDiagnosticSchema,
  type ProviderAuthorizationDiagnostic,
} from "@lcode/shared";

function abortedError(): Error {
  return new DOMException("Provider operation was cancelled", "AbortError");
}
const WORKER_CLOSE_BUDGET_MS = 1_000;

/** Internal transport, exported separately only for deterministic local fixtures. */
export class PluginWorkerConnection {
  private readonly worker: Worker;
  private readonly pending = new Map<number, PendingCall>();
  private sequence = 0;
  private closed = false;
  private readonly exit: Promise<number>;
  private disposing?: Promise<void>;
  private readonly lifetime = new AbortController();

  private readonly refreshes = new PluginRefreshOwnership(() => !this.closed);
  private readonly children = new PluginChildOwner();
  private readonly stderrTail = new WorkerStderrTail();

  constructor(
    channel: string,
    fixtureOrigin?: string,
    fixtureH2Origin?: string,
    fixtureLocalHome?: string,
    private readonly networkOptions?: AuthDriverNetworkOptions,
    private readonly dependencies: {
      worker?: Worker;
      idle?(): void;
      closed?(): void;
      toolContinuation?(fact: ToolContinuationFact): void;
    } = {},
  ) {
    this.worker =
      dependencies.worker ??
      new Worker(PLUGIN_WORKER_SOURCE, {
        eval: true,
        // 完整 JS bundle 不需要宿主 loader；继承 tsx/preload 会重复启动编译器，甚至执行宿主专用代码。
        execArgv: [],
        workerData: {
          channel,
          ...(fixtureOrigin ? { fixtureOrigin, fixtureH2Origin, fixtureLocalHome } : {}),
        },
        // A provider must never forward a raw console log containing its tokens.
        stdout: true,
        stderr: true,
      });
    this.worker.stdout?.resume();
    this.worker.stderr?.on("data", (chunk: Buffer | string) => this.stderrTail.append(chunk));
    this.worker.stderr?.resume();
    const threadId = this.worker.threadId;
    const data = fixtureLocalHome && join(fixtureLocalHome, "data");
    const bin = managedAgyPath(
      data ? { LOCALAPPDATA: data, XDG_DATA_HOME: data } : process.env,
      fixtureLocalHome,
    );
    this.exit = new Promise<number>((resolve) => {
      this.worker.once("exit", (code) => {
        this.closed = true;
        this.lifetime.abort(abortedError());
        void this.refreshes.shutdown();
        void this.children.close().catch(() => {});
        this.failAll(this.stderrTail.exitError("Provider plugin worker stopped", code));
        resolve(code);
        this.dependencies.closed?.();
      });
    }).then(async (code) => {
      // Worker 与 Host 共享 PID；强制结束线程后只能由确认 exit 的父 owner 回收其锁。
      if (channel === "antigravity-cli" && threadId > 0)
        await releaseManagedAgyLocks({ bin, pid: process.pid, threadId });
      return code;
    });
    void this.exit.catch(() => {});
    this.worker.on("error", (error) => {
      void this.children.close().catch(() => {});
      this.closed = true;
      this.lifetime.abort(abortedError());
      this.failAll(error instanceof Error ? error : new Error(String(error)));
      this.dependencies.closed?.();
    });
    this.worker.on("message", (message: WorkerMessage) => {
      void this.receive(message).catch((error: unknown) => {
        this.failAll(error instanceof Error ? error : new Error(String(error)));
        void this.dispose().catch(() => {});
      });
    });
    // Worker 加第一个 message listener 会重新 ref；注册后再标记 handle 空闲。
    // 捕获的 stdio 仍有独立 ref，物理释放始终依赖 dispose 确认 exit，不能只靠 unref。
    this.worker.unref();
  }

  get busy(): boolean {
    return this.pending.size > 0 || this.refreshes.size > 0;
  }

  async call<T>(
    operation: string,
    params: Record<string, unknown> = {},
    context?: AuthDriverContext,
    signal?: AbortSignal,
    killOnAbort = false,
    requestOwner?: Request,
    observeAuthorization?: (diagnostic: ProviderAuthorizationDiagnostic) => void,
  ): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Provider plugin driver is disposed"));
    const signals = [context?.signal, signal].filter((item): item is AbortSignal => Boolean(item));
    const combined = signals.length ? AbortSignal.any(signals) : undefined;
    if (combined?.aborted) return Promise.reject(abortedError());
    const network = await this.networkOptions?.resolveNetwork();
    if (this.closed || combined?.aborted) throw abortedError();
    const id = ++this.sequence;
    this.worker.ref();
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        const pending = this.pending.get(id);
        if (!pending) return;
        pending.aborted = true;
        this.finish(id, abortedError());
        this.worker.postMessage({ kind: "cancel", id });
        // 授权插件可能拥有 loopback server、CLI 子进程和轮询定时器。
        // 取消授权必须销毁其 worker，不能只丢弃 Promise 留下后台登录。
        if (killOnAbort) void this.dispose().catch(() => {});
      };
      const pending: PendingCall = {
        requestOwner,
        observeAuthorization,
        resolve: (value) => resolve(value as T),
        reject,
        context,
        cleanup: () => combined?.removeEventListener("abort", cancel),
        settled: false,
        aborted: false,
      };
      this.pending.set(id, pending);
      combined?.addEventListener("abort", cancel, { once: true });
      try {
        this.worker.postMessage({
          kind: "call",
          id,
          operation,
          context: Boolean(context),
          routingSingleAttempt: context?.routingSingleAttempt === true,
          ...params,
          network,
        });
      } catch (error) {
        this.finish(
          id,
          error instanceof Error ? error : new Error("Provider message dispatch failed"),
        );
      }
    });
  }

  dispose(options?: { deadlineAt?: number }): Promise<void> {
    if (this.disposing) return this.disposing;
    this.lifetime.abort(abortedError());
    // 先从父端关闭子树，不能让 worker 先杀根进程后丢失 Windows 的祖先关系。
    const hadActiveChildren = this.children.hasActive;
    const childrenClosing = this.children.close();
    void childrenClosing.catch(() => {});
    if (!this.closed) {
      this.closed = true;
      this.failAll(abortedError());
      this.worker.ref();
      this.worker.postMessage({ kind: "dispose" });
    }
    this.disposing = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // 根因：worker.mjs 需等子进程 close 后才 exit(0)，而父端 POSIX/Windows 杀树（1.25s~2s）超过 1s 预算会被误判为 Worker 卡死。
        if (hadActiveChildren) await this.children.closeWithinDeadline(options?.deadlineAt);
        const exitOk = this.exit.then((code) => {
          if (code !== 0)
            throw this.stderrTail.exitError(`Provider worker cleanup failed (exit ${code})`, code);
        });
        const outcome = await Promise.race([
          Promise.allSettled([this.refreshes.drain(), childrenClosing, exitOk]).then((results) => {
            const failures = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
            if (failures.length)
              throw new AggregateError(failures, "Provider worker resource cleanup failed");
            return "exited" as const;
          }),
          new Promise<"pending">((resolve) => {
            const waitMs = Math.min(
              WORKER_CLOSE_BUDGET_MS,
              (options?.deadlineAt ?? Infinity) - Date.now(),
            );
            timer = setTimeout(() => resolve("pending"), Math.max(0, waitMs));
          }),
        ]);
        if (outcome === "pending") {
          if (this.worker.threadId === -1)
            throw new Error(
              this.refreshes.size
                ? "Provider credential cleanup remains pending after worker exit"
                : "Provider upload cleanup remains pending after worker exit",
            );
          // 只终止本账号创建的 Worker；强制结束必须报告，不能伪装优雅关闭 ACK。
          await this.worker.terminate();
          await this.exit;
          throw new Error("Provider worker cleanup required forced termination");
        }
      } finally {
        if (timer) clearTimeout(timer);
        // 强制终止 worker 也不能跳过已启动的 OS 子树回收。
        await this.children.close();
      }
    })();
    return this.disposing;
  }

  private finish(id: number, error?: Error, value?: unknown): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.cleanup();
    if (error) {
      if (pending.stream) pending.stream.error(error);
      if (!pending.settled) pending.reject(error);
    } else if (pending.stream) pending.stream.close();
    else if (!pending.settled) pending.resolve(value);
    if (this.pending.size === 0 && !this.refreshes.size) this.worker.unref();
    this.dependencies.idle?.();
  }

  private failAll(error: Error): void {
    for (const id of this.pending.keys()) this.finish(id, error);
  }

  private async receive(message: WorkerMessage): Promise<void> {
    if (message.kind === "tool-continuation") {
      const fact = {
        sessionScope: message.sessionScope!,
        model: message.model!,
        toolIds: message.toolIds!,
      };
      if (!this.closed && validToolContinuation(fact)) this.dependencies.toolContinuation?.(fact);
      return;
    }
    if (message.kind === "child-start") {
      this.children.started(message.id);
      return;
    }
    if (message.kind === "child-exit") {
      this.children.exited(message.id);
      return;
    }
    if (message.kind === "child-stop") {
      if (!Number.isSafeInteger(message.id) || message.id <= 0)
        throw new Error("Invalid child cleanup request");
      try {
        await this.children.stop(message.id);
        this.worker.postMessage({ kind: "child-stopped", id: message.id });
      } catch {
        this.worker.postMessage({ kind: "child-stopped", id: message.id, failed: true });
      }
      return;
    }
    if (message.kind === "refresh-end") {
      if (
        !Number.isSafeInteger(message.operationId) ||
        message.operationId! < 1 ||
        typeof message.admitted !== "boolean"
      )
        throw new Error("Invalid refresh completion");
      await this.refreshes.end(message.operationId!, message.admitted);
      if (!this.pending.size && !this.refreshes.size) this.worker.unref();
      this.dependencies.idle?.();
      return;
    }
    if (message.kind === "disposed") return;
    if (message.kind === "credential") {
      await this.credential(message);
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending || pending.aborted || this.closed) return;
    switch (message.kind) {
      case "authorization-diagnostic": {
        const parsed = providerAuthorizationDiagnosticSchema.safeParse(message.diagnostic);
        if (parsed.success) pending.observeAuthorization?.(parsed.data);
        break;
      }
      case "result":
        this.finish(message.id, undefined, message.value);
        break;
      case "error":
        this.finish(
          message.id,
          Object.assign(
            new Error(message.error?.message || "Provider operation failed"),
            message.error,
          ),
        );
        break;
      case "response": {
        const noBody = [204, 205, 304].includes(message.status ?? 200);
        const body = noBody
          ? null
          : new ReadableStream<Uint8Array>(
              {
                start: (controller) => {
                  pending.stream = controller;
                },
                pull: () => {
                  this.worker.postMessage({ kind: "pull", id: message.id });
                },
                cancel: () => {
                  pending.stream = undefined;
                  this.worker.postMessage({ kind: "cancel", id: message.id });
                  this.finish(message.id);
                },
              },
              { highWaterMark: 0 },
            );
        pending.settled = true;
        pending.resolve(
          new Response(body, {
            status: message.status,
            statusText: message.statusText,
            headers: message.headers,
          }),
        );
        if (noBody) this.worker.postMessage({ kind: "pull", id: message.id });
        break;
      }
      case "chunk":
        if (message.bytes) pending.stream?.enqueue(message.bytes);
        break;
      case "end":
        this.finish(message.id);
        break;
    }
  }

  private async credential(message: WorkerMessage): Promise<void> {
    const id = message.operationId ?? -1,
      pending = this.pending.get(id);
    try {
      const snapshot = this.refreshes.read(id);
      if (message.action === "refresh-begin") {
        if (!Number.isSafeInteger(message.callId) || message.callId! < 1)
          throw new Error("Invalid refresh call");
        const allowed = await this.refreshes.begin(
          id,
          pending?.context,
          () =>
            this.pending.get(id) === pending &&
            !!pending &&
            !pending.aborted &&
            !pending.context?.signal?.aborted,
        );
        if (allowed) this.worker.ref();
        if (!this.closed)
          this.worker.postMessage({
            kind: "credential-result",
            callId: message.callId,
            value: { allowed },
          });
        return;
      }
      if (
        snapshot &&
        !this.closed &&
        (message.action === "read" || (message.action === "write" && message.grant))
      ) {
        const value =
          message.action === "read"
            ? snapshot
            : { refreshCommitted: await this.refreshes.write(id, message.grant!) };
        if (!this.closed)
          this.worker.postMessage({ kind: "credential-result", callId: message.callId, value });
        return;
      }
      if (!pending?.context || pending.aborted || this.closed || pending.context.signal?.aborted)
        throw abortedError();
      let value: AuthGrant | null | undefined;
      if (message.action === "read") value = await pending.context.read();
      else if (message.action === "signin" && message.signIn)
        await pending.context.reportSignIn?.(message.signIn);
      else if (message.action === "write" && message.grant)
        await pending.context.write(message.grant);
      else throw new Error("Invalid plugin credential operation");
      // Host generation/CAS guards write(), and this check discards a read whose
      // account was cancelled while the encrypted store was being read.
      if (
        pending.aborted ||
        this.closed ||
        !this.pending.has(message.operationId!) ||
        pending.context.signal?.aborted
      )
        throw abortedError();
      this.worker.postMessage({ kind: "credential-result", callId: message.callId, value });
    } catch (error) {
      if (!this.closed)
        this.worker.postMessage({
          kind: "credential-result",
          callId: message.callId,
          error: {
            message: error instanceof Error ? error.message : "Credential operation failed",
          },
        });
    }
  }
}
