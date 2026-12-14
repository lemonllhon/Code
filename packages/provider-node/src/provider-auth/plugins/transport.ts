import { createHash } from "node:crypto";
import type { Worker } from "node:worker_threads";
import type { HostApiNetworkOptions } from "../../network-transport.js";
import type {
  AuthDriverContext,
  AuthDriverNetworkOptions,
  AuthDriverToolContinuationDiagnostic,
} from "../driver.js";
import { PluginWorkerConnection } from "./connection.js";
import { waitForNetworkResult } from "../../network-request-lifecycle.js";
import { readNetworkRequestBody } from "../../network-request-body.js";
import { NetworkCleanup } from "../../network-cleanup.js";
import {
  diagnoseToolContinuationMismatch,
  requestToolContinuation,
  type ToolContinuationFact,
} from "./tool-continuation.js";

interface Epoch {
  connection: PluginWorkerConnection;
  network?: HostApiNetworkOptions;
  key?: string;
  retired: boolean;
  requests: number;
  challenges: number;
  tools: Map<string, ToolContinuationFact>;
  closing?: Promise<void>;
}
interface ChallengeLease {
  epoch: Epoch;
  rawId: number;
  cleanup(): void;
  completing?: boolean;
}
type CallArgs = Parameters<PluginWorkerConnection["call"]>;
function aborted(): Error {
  return new DOMException("Provider operation was cancelled", "AbortError");
}
function fingerprint(network: HostApiNetworkOptions | undefined): string {
  // 配置认证信息只在原请求内存中使用；比较键不可输出密码或依赖对象属性顺序。
  return createHash("sha256")
    .update(
      JSON.stringify([
        network !== undefined,
        network?.httpProxy,
        network?.noProxy,
        network?.caCertPath,
        network?.useSystemCa,
        network?.forceDirect,
        network?.http2,
        network?.proxyTunnel,
      ]),
    )
    .digest("hex");
}

/** Account-scoped network admission. Connections retain the original resource/CAS owner. */
export class PluginWorkerTransport {
  private readonly epochs = new Set<Epoch>();
  private readonly challenges = new Map<number, ChallengeLease>();
  private current: Epoch;
  private admission: Promise<void> = Promise.resolve();
  private sequence = 0;
  private closed = false;
  private disposing?: Promise<void>;
  private readonly lifetime = new AbortController();
  private readonly uploads = new NetworkCleanup();
  private readonly toolIdleListeners = new Set<() => void>();
  private readonly toolDiagnosticListeners = new Set<
    (diagnostic: AuthDriverToolContinuationDiagnostic) => void
  >();
  constructor(
    private readonly channel: string,
    private readonly fixtureOrigin?: string,
    private readonly fixtureH2Origin?: string,
    private readonly fixtureLocalHome?: string,
    private readonly networkOptions?: AuthDriverNetworkOptions,
    private readonly dependencies: { worker?: Worker; createWorker?(): Worker } = {},
  ) {
    // 保留原构造/测试注入语义；初始 Worker 第一次 admission 才绑定网络事实。
    this.current = this.create(undefined, undefined, dependencies.worker);
  }

  private create(network?: HostApiNetworkOptions, key?: string, worker?: Worker): Epoch {
    const epoch: Epoch = {
      connection: undefined!,
      network,
      key,
      retired: false,
      requests: 0,
      challenges: 0,
      tools: new Map(),
    };
    epoch.connection = new PluginWorkerConnection(
      this.channel,
      this.fixtureOrigin,
      this.fixtureH2Origin,
      this.fixtureLocalHome,
      { resolveNetwork: async () => epoch.network! },
      {
        worker: worker ?? this.dependencies.createWorker?.(),
        idle: () => this.drain(epoch),
        closed: () => {
          const hadTools = this.hasActiveToolContinuation();
          epoch.retired = true;
          epoch.tools.clear();
          this.notifyToolContinuationIdleIfCleared(hadTools);
          this.drain(epoch);
        },
        toolContinuation: (fact) => {
          const hadTools = this.hasActiveToolContinuation();
          const key = JSON.stringify([fact.sessionScope, fact.model]);
          if (fact.toolIds.length) epoch.tools.set(key, fact);
          else epoch.tools.delete(key);
          this.notifyToolContinuationIdleIfCleared(hadTools);
          this.drain(epoch);
        },
      },
    );
    this.epochs.add(epoch);
    return epoch;
  }

  private drain(epoch: Epoch): void {
    if (
      !epoch.retired ||
      epoch.requests ||
      epoch.challenges ||
      epoch.tools.size ||
      epoch.connection.busy ||
      epoch.closing
    )
      return;
    // 先占关闭槽；connection.failAll 会同步发 idle，不能重入同一次 dispose。
    epoch.closing = Promise.resolve().then(() => epoch.connection.dispose());
    // 正常旧代被动排空；关闭失败保留给总 dispose 报告，不能变成未处理 rejection。
    void epoch.closing.then(
      () => this.epochs.delete(epoch),
      () => {},
    );
  }

  private select(signal: AbortSignal, authorization = false): Promise<Epoch> {
    const next = this.admission.then(async () => {
      if (this.closed || signal?.aborted) throw aborted();
      // resolver 只读且不可强制取消；原等待可被取消，迟到结果不能参与选择或回滚代次。
      const resolved = await waitForNetworkResult(
        this.networkOptions?.resolveNetwork() ?? Promise.resolve(undefined),
        signal,
      );
      if (this.closed || signal?.aborted) throw aborted();
      const network = resolved && { ...resolved };
      const key = fingerprint(network);
      let epoch = this.current;
      if (epoch.key === undefined) {
        epoch.key = key;
        epoch.network = network;
      } else if (epoch.key !== key || epoch.retired || epoch.closing) {
        epoch.retired = true;
        this.drain(epoch);
        this.current = epoch = this.create(network, key);
      }
      // 授权挑战独占这一代，后续业务不能共享其取消域。
      // HTTP EOF 后仍可能有 vendor 工具 owner；授权取消不能借此回收原工具 Run。
      if (authorization && (epoch.requests || epoch.connection.busy || epoch.tools.size)) {
        epoch.retired = true;
        this.drain(epoch);
        this.current = epoch = this.create(network, key);
      }
      epoch.requests++;
      if (authorization) epoch.retired = true;
      return epoch;
    });
    this.admission = next.then(
      () => {},
      () => {},
    );
    return waitForNetworkResult(next, signal, (epoch) => {
      // 选择完成到外层 Promise 交付之间仍可取消；迟到租约必须归还原连接。
      epoch.requests--;
      this.drain(epoch);
    });
  }

  async fetch(request: Request, context?: AuthDriverContext): Promise<Response> {
    const signal = AbortSignal.any([
      this.lifetime.signal,
      request.signal,
      ...(context?.signal ? [context.signal] : []),
    ]);
    const body = await readNetworkRequestBody(request.body, signal, (key, run) =>
      this.uploads.retain(key, run),
    );
    signal.throwIfAborted();
    const selected = await this.select(signal);
    let epoch = selected;
    try {
      const continuation =
        this.channel === "antigravity-cli" || this.channel === "cursor"
          ? requestToolContinuation(body, context?.requestSessionKey)
          : undefined;
      const matches = continuation
        ? [...this.epochs].filter((entry) => {
            const fact = entry.tools.get(
              JSON.stringify([continuation.sessionScope, continuation.model]),
            );
            return (
              !entry.closing &&
              fact &&
              continuation.toolIds.every((id) => fact.toolIds.includes(id))
            );
          })
        : [];
      // 只续接 vendor 原工具 owner 证明的当前集合；受信任 Runtime 在无活跃租约时声明受控重建允许放行，多代歧义与未放行崩溃仍 409。
      if (
        this.channel === "antigravity-cli" &&
        continuation &&
        matches.length !== 1 &&
        !(context?.allowDetachedToolContinuation === true && matches.length === 0)
      ) {
        if (this.toolDiagnosticListeners.size) {
          const diagnostic = diagnoseToolContinuationMismatch(
            this.channel,
            continuation,
            this.epochs,
            matches.length,
            { allowDetachedToolContinuation: context?.allowDetachedToolContinuation },
          );
          for (const listener of Array.from(this.toolDiagnosticListeners)) listener(diagnostic);
        }
        return Response.json(
          {
            error: {
              code: "OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE",
              type: "invalid_request_error",
              message: "The original CLI tool continuation is no longer available",
            },
          },
          { status: 409 },
        );
      }
      if (matches.length === 1 && matches[0] !== selected) {
        epoch = matches[0]!;
        epoch.requests++;
        selected.requests--;
        this.drain(selected);
      }
      return await epoch.connection.call<Response>(
        "fetch",
        {
          request: {
            url: request.url,
            method: request.method,
            headers: [...request.headers],
            body,
          },
          requestSessionKey: context?.requestSessionKey,
          requestWorkspaceKey: context?.requestWorkspaceKey,
          requestTurnKey: context?.requestTurnKey,
        },
        context,
        request.signal,
        false,
        request,
      );
    } finally {
      epoch.requests--;
      this.drain(epoch);
    }
  }

  async call<T>(...args: CallArgs): Promise<T> {
    const [operation, params = {}, context, signal] = args;
    if (operation === "complete" || operation === "completeMany") {
      const id = params.challengeId;
      const lease = typeof id === "number" ? this.challenges.get(id) : undefined;
      if (!lease || lease.completing || this.closed || signal?.aborted)
        throw new Error("Authorization attempt no longer exists");
      lease.completing = true;
      lease.epoch.requests++;
      const completeArgs: CallArgs = [...args];
      completeArgs[1] = { ...params, challengeId: lease.rawId };
      try {
        return await lease.epoch.connection.call<T>(...completeArgs);
      } finally {
        if (this.challenges.delete(id as number)) {
          lease.cleanup();
          lease.epoch.challenges--;
        }
        lease.epoch.requests--;
        this.drain(lease.epoch);
      }
    }
    const combined = AbortSignal.any([
      this.lifetime.signal,
      ...[context?.signal, signal].filter((item): item is AbortSignal => Boolean(item)),
    ]);
    const epoch = await this.select(combined, operation === "authorize");
    try {
      const value = await epoch.connection.call<T>(...args);
      if (operation !== "authorize") return value;
      const challenge = value as T & { challengeId: number };
      if (!Number.isSafeInteger(challenge?.challengeId))
        throw new Error("Provider gave no authorization challenge");
      if (combined.aborted) throw aborted();
      const id = ++this.sequence;
      const cancel = () => this.cancelChallenge(id);
      combined.addEventListener("abort", cancel, { once: true });
      epoch.challenges++;
      this.challenges.set(id, {
        epoch,
        rawId: challenge.challengeId,
        cleanup: () => combined.removeEventListener("abort", cancel),
      });
      return { ...challenge, challengeId: id };
    } finally {
      epoch.requests--;
      this.drain(epoch);
    }
  }

  cancelChallenge(id: number): void {
    const lease = this.challenges.get(id);
    if (!lease) return;
    this.challenges.delete(id);
    lease.cleanup();
    lease.epoch.challenges--;
    lease.epoch.retired = true;
    // 授权独占代次；显式取消也要终止正在执行 complete 的子进程/轮询。
    lease.epoch.closing ??= Promise.resolve().then(() => lease.epoch.connection.dispose());
    void lease.epoch.closing.then(
      () => this.epochs.delete(lease.epoch),
      () => {},
    );
  }

  hasActiveToolContinuation(): boolean {
    return [...this.epochs].some((epoch) => !epoch.closing && epoch.tools.size > 0);
  }
  onToolContinuationIdle(listener: () => void): () => void {
    this.toolIdleListeners.add(listener);
    return () => void this.toolIdleListeners.delete(listener);
  }
  onToolContinuationDiagnostic(
    listener: (diagnostic: AuthDriverToolContinuationDiagnostic) => void,
  ): () => void {
    this.toolDiagnosticListeners.add(listener);
    return () => void this.toolDiagnosticListeners.delete(listener);
  }
  private notifyToolContinuationIdleIfCleared(hadTools: boolean): void {
    if (!hadTools || this.hasActiveToolContinuation()) return;
    for (const listener of Array.from(this.toolIdleListeners)) listener();
  }

  dispose(options?: { deadlineAt?: number }): Promise<void> {
    if (this.disposing) return this.disposing;
    this.closed = true;
    this.toolIdleListeners.clear();
    this.toolDiagnosticListeners.clear();
    this.lifetime.abort(aborted());
    for (const lease of this.challenges.values()) lease.cleanup();
    this.challenges.clear();
    this.disposing = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const connections = Promise.allSettled(
        [...this.epochs].map((epoch) => {
          epoch.challenges = 0;
          epoch.closing ??= Promise.resolve().then(() => epoch.connection.dispose(options));
          return epoch.closing;
        }),
      );
      const cleanup = this.uploads.drain().then(() => true);
      try {
        const drained = await Promise.race([
          cleanup,
          new Promise<false>((resolve) => {
            timer = setTimeout(
              () => resolve(false),
              Math.max(0, Math.min(1000, (options?.deadlineAt ?? Infinity) - Date.now())),
            );
          }),
        ]);
        const results = await connections;
        if (!drained) throw new Error("Provider upload cleanup remains pending after worker exit");
        const errors = results
          .filter((result) => result.status === "rejected")
          .map((result) => result.reason);
        if (errors.length === 1) throw errors[0];
        if (errors.length)
          throw new AggregateError(errors, "Provider network epoch cleanup failed");
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    return this.disposing;
  }
}
