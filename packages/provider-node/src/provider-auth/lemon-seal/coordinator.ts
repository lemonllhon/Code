import { Worker } from "node:worker_threads";
import type { AuthDriverContext, AuthDriverNetworkOptions } from "../driver.js";
import type { OpenAIAuthDriver } from "../native/openai.js";
import { resolveLemonSealBinaryPath } from "./binary-resolver.js";
import {
  CaBundleCache,
  hydrateWorkerError,
  projectSerializableContext,
} from "./network-helpers.js";
import { SealProcessClient } from "./seal-client.js";
import { dispatchSealedUpstream } from "./upstream-bridge.js";

export type CodexOAuthSubset = Pick<OpenAIAuthDriver, "methods" | "authorize" | "fresh">;

export interface LemonSealedDriverTestHooks {
  fetch?: typeof fetch;
  oauth?: { codex: CodexOAuthSubset };
  binaryPath?: string;
  staticProofOverride?: Uint8Array;
}

interface ActiveOperation {
  context: AuthDriverContext;
  resolve?: (value: unknown) => void;
  reject: (error: Error) => void;
  stream?: {
    onHead(status: number, headers: [string, string][]): void;
    onChunk(chunk: Uint8Array): void;
    onEnd(): void;
  };
  cleanupSignal?: () => void;
}

export class LazySealedCoordinator {
  #initPromise?: Promise<void>;
  #seal?: SealProcessClient;
  #worker?: Worker;
  #disposed = false;
  #opSeq = 0;
  #activeToolContinuation = false;
  readonly #idleListeners = new Set<() => void>();
  readonly #ops = new Map<number, ActiveOperation>();
  readonly #upstreamAborts = new Map<number, () => void>();
  readonly #caCache = new CaBundleCache();

  constructor(
    private readonly codexOAuth: CodexOAuthSubset,
    private readonly networkOptions?: AuthDriverNetworkOptions,
    private readonly testHooks?: LemonSealedDriverTestHooks,
  ) {}

  get hasActiveToolContinuation(): boolean {
    return this.#activeToolContinuation;
  }

  get sealPid(): number | undefined {
    return this.#seal?.pid;
  }

  onToolContinuationIdle(listener: () => void): () => void {
    this.#idleListeners.add(listener);
    return () => this.#idleListeners.delete(listener);
  }

  async #ensureStarted(): Promise<void> {
    if (this.#disposed) throw new Error("Provider driver disposed");
    if (!this.#initPromise) {
      this.#initPromise = this.#boot().catch((err) => {
        this.#initPromise = undefined;
        throw err;
      });
    }
    await this.#initPromise;
  }

  async #boot(): Promise<void> {
    const binaryPath = resolveLemonSealBinaryPath({ binaryPath: this.testHooks?.binaryPath });
    if (!binaryPath) {
      throw new Error("OAUTH_PLUGIN_UNAVAILABLE: lcode-lemon-seal binary missing");
    }

    const seal = new SealProcessClient(binaryPath, this.testHooks?.staticProofOverride);
    try {
      const { js, bootJson } = await seal.requestBoot();
      const boot = JSON.parse(bootJson.toString("utf8")) as unknown;
      bootJson.fill(0);
      const code = js.toString("utf8");
      js.fill(0);

      const worker = new Worker(code, {
        eval: true,
        execArgv: [],
        workerData: { boot },
        stdout: true,
        stderr: true,
      });
      worker.stdout.resume();
      worker.stderr.resume();

      worker.on("message", (msg: Record<string, unknown>) => {
        void this.#onWorkerMessage(msg);
      });
      worker.on("error", (err) => {
        this.#failAllOps(err instanceof Error ? err : new Error(String(err)));
      });
      worker.once("exit", () => {
        this.#activeToolContinuation = false;
        this.#failAllOps(new Error("Sealed provider worker exited"));
      });

      this.#seal = seal;
      this.#worker = worker;
    } catch (err) {
      await seal.close();
      throw err;
    }
  }

  async #onWorkerMessage(msg: Record<string, unknown>): Promise<void> {
    const t = msg.t;
    const id = typeof msg.id === "number" ? msg.id : 0;

    if (t === "cont") {
      this.#activeToolContinuation = Boolean(msg.active);
      return;
    }
    if (t === "idle") {
      this.#activeToolContinuation = Boolean(msg.active);
      for (const listener of this.#idleListeners) listener();
      return;
    }
    if (t === "meta") {
      const p = msg.p as { o: string; s: string };
      try {
        const v = await this.#seal!.requestMeta(p.o || "", p.s || "");
        this.#worker?.postMessage({ t: "cres", id, v });
      } catch (err) {
        this.#worker?.postMessage({
          t: "cres",
          id,
          err: { message: err instanceof Error ? err.message : String(err) },
        });
      }
      return;
    }
    if (t === "omethods") {
      try {
        const v = await this.codexOAuth.methods();
        this.#worker?.postMessage({ t: "cres", id, v });
      } catch (err) {
        this.#worker?.postMessage({
          t: "cres",
          id,
          err: { message: err instanceof Error ? err.message : String(err) },
        });
      }
      return;
    }
    if (t === "ofresh") {
      const p = msg.p as { opId: number };
      const op = this.#ops.get(p.opId);
      if (!op) {
        this.#worker?.postMessage({ t: "cres", id, err: { message: "Operation expired" } });
        return;
      }
      try {
        const grant = await this.codexOAuth.fresh(op.context);
        this.#worker?.postMessage({ t: "cres", id, v: grant });
      } catch (err) {
        const e = err as Error & { signIn?: string };
        this.#worker?.postMessage({
          t: "cres",
          id,
          err: { message: e.message || String(err), name: e.name, signIn: e.signIn },
        });
      }
      return;
    }
    if (t === "uexec") {
      if (!this.#seal || this.#disposed) return;
      const req = msg.p as { u: string; m: string; h: Record<string, string>; b: Uint8Array };
      void dispatchSealedUpstream({
        upId: id,
        req,
        seal: this.#seal,
        getWorker: () => this.#worker,
        networkOptions: this.networkOptions,
        customFetch: this.testHooks?.fetch,
        caCache: this.#caCache,
        upstreamAborts: this.#upstreamAborts,
      });
      return;
    }
    if (t === "uabort") {
      const cancel = this.#upstreamAborts.get(id);
      this.#upstreamAborts.delete(id);
      cancel?.();
      return;
    }

    const op = this.#ops.get(id);
    if (!op) return;

    if (t === "ok") {
      op.cleanupSignal?.();
      this.#ops.delete(id);
      op.resolve?.(msg.v);
    } else if (t === "err") {
      op.cleanupSignal?.();
      this.#ops.delete(id);
      op.reject(hydrateWorkerError(msg.err as Record<string, unknown>));
    } else if (t === "rhead") {
      op.stream?.onHead(msg.status as number, msg.headers as [string, string][]);
    } else if (t === "rchunk") {
      op.stream?.onChunk(msg.chunk as Uint8Array);
    } else if (t === "rend") {
      op.cleanupSignal?.();
      this.#ops.delete(id);
      op.stream?.onEnd();
    }
  }

  async callUnary<T>(kind: "models" | "catalog" | "quota", context: AuthDriverContext): Promise<T> {
    context.signal?.throwIfAborted();
    await this.#ensureStarted();
    context.signal?.throwIfAborted();

    const id = ++this.#opSeq;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        this.#ops.delete(id);
        this.#worker?.postMessage({ t: "abort", id });
        reject(context.signal?.reason ?? new DOMException("Aborted", "AbortError"));
      };
      context.signal?.addEventListener("abort", onAbort, { once: true });
      this.#ops.set(id, {
        context,
        resolve: resolve as (v: unknown) => void,
        reject,
        cleanupSignal: () => context.signal?.removeEventListener("abort", onAbort),
      });
      this.#worker!.postMessage({ t: kind, id, ctx: projectSerializableContext(context) });
    });
  }

  async callFetch(request: Request, context: AuthDriverContext): Promise<Response> {
    const signals = [context.signal, request.signal].filter(Boolean) as AbortSignal[];
    const combined = signals.length ? AbortSignal.any(signals) : undefined;
    combined?.throwIfAborted();
    await this.#ensureStarted();
    combined?.throwIfAborted();

    const rawBody =
      request.method === "GET" || request.method === "HEAD"
        ? new Uint8Array(0)
        : new Uint8Array(await request.arrayBuffer());
    combined?.throwIfAborted();

    const headers: [string, string][] = [];
    request.headers.forEach((v, k) => headers.push([k, v]));

    const id = ++this.#opSeq;
    return new Promise<Response>((resolve, reject) => {
      let settledHead = false;
      let streamCtrl: ReadableStreamDefaultController<Uint8Array> | undefined;

      const onAbort = () => {
        this.#ops.delete(id);
        this.#worker?.postMessage({ t: "abort", id });
        const err =
          combined?.reason instanceof Error
            ? combined.reason
            : new DOMException("Aborted", "AbortError");
        if (!settledHead) reject(err);
        else {
          try {
            streamCtrl?.error(err);
          } catch {
            // ignore
          }
        }
      };
      combined?.addEventListener("abort", onAbort, { once: true });

      this.#ops.set(id, {
        context: { ...context, signal: combined },
        reject: (err) => {
          if (!settledHead) reject(err);
          else {
            try {
              streamCtrl?.error(err);
            } catch {
              // ignore
            }
          }
        },
        cleanupSignal: () => combined?.removeEventListener("abort", onAbort),
        stream: {
          onHead: (status, resHeaders) => {
            settledHead = true;
            const stream = new ReadableStream<Uint8Array>({
              start(controller) {
                streamCtrl = controller;
              },
              cancel: () => {
                combined?.removeEventListener("abort", onAbort);
                this.#ops.delete(id);
                this.#worker?.postMessage({ t: "abort", id });
              },
            });
            resolve(new Response(stream, { status, headers: resHeaders }));
          },
          onChunk: (chunk) => {
            try {
              streamCtrl?.enqueue(new Uint8Array(chunk));
            } catch {
              // ignore
            }
          },
          onEnd: () => {
            try {
              streamCtrl?.close();
            } catch {
              // ignore
            }
          },
        },
      });

      this.#worker!.postMessage({
        t: "fetch",
        id,
        req: { url: request.url, method: request.method, headers, body: rawBody },
        ctx: projectSerializableContext(context),
      });
    });
  }

  #failAllOps(err: Error): void {
    // Worker 异常退出也必须撤销准备中的请求，避免无人接收回执时继续发送。
    for (const cancel of this.#upstreamAborts.values()) cancel();
    this.#upstreamAborts.clear();
    for (const op of this.#ops.values()) {
      op.cleanupSignal?.();
      op.reject(err);
    }
    this.#ops.clear();
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#failAllOps(new Error("Provider driver disposed"));

    const worker = this.#worker;
    this.#worker = undefined;
    const seal = this.#seal;
    this.#seal = undefined;

    if (worker) {
      await worker.terminate().catch(() => {});
    }
    if (seal) {
      await seal.close().catch(() => {});
    }
  }
}
