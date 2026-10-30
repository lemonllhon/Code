import { createBoundedWorker, runtimeMemoryBudget } from "@lcode/shared/node";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { RgArg } from "ripgrep";
import { executeRipgrepWorker } from "./ripgrep-worker-runtime.js";
import { runNativeRipgrep } from "./ripgrep-native.js";
import {
  SEARCH_TIMEOUT_MS,
  SEARCH_STDOUT_BYTES,
  SEARCH_STDERR_BYTES,
  completeSearchLines,
  searchAbortError,
  type SearchProcessResult,
} from "./search-bounds.js";

declare const __LCODE_SEARCH_WORKER_SOURCE__: string | undefined;
interface RipgrepWorker {
  once(event: "message", listener: (message: unknown) => void): void;
  on?(event: "message", listener: (message: unknown) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
  once(event: "exit", listener: (code: number) => void): void;
  terminate(): Promise<number>;
}
interface RipgrepWorkerData {
  args: string[];
  preopens: Record<string, string>;
  maxOutputBytes: number;
  maxStderrBytes: number;
}
type RipgrepWorkerFactory = (data: RipgrepWorkerData) => RipgrepWorker;
let ripgrepWorkerFactoryForTests: RipgrepWorkerFactory | undefined;
let ripgrepTimeoutMsForTests: number | undefined;
let activeSearches = 0;
export function setRipgrepWorkerFactoryForTests(
  factory: RipgrepWorkerFactory | undefined,
): () => void {
  const previous = ripgrepWorkerFactoryForTests;
  ripgrepWorkerFactoryForTests = factory;
  return () => {
    ripgrepWorkerFactoryForTests = previous;
  };
}
export function setRipgrepTimeoutMsForTests(timeoutMs: number | undefined): () => void {
  const previous = ripgrepTimeoutMsForTests;
  ripgrepTimeoutMsForTests = timeoutMs;
  return () => {
    ripgrepTimeoutMsForTests = previous;
  };
}
export class RipgrepRuntimeFailure extends Error {
  constructor(override readonly cause: unknown) {
    super(
      "Isolated ripgrep failed; narrow the search and retry. No main-thread fallback was started.",
    );
    this.name = "RipgrepRuntimeFailure";
  }
}
export async function runBundledRipgrep(
  args: readonly RgArg[],
  preopens: Record<string, string>,
  options: { signal?: AbortSignal; forceWorker?: boolean } = {},
): Promise<SearchProcessResult> {
  if (options.signal?.aborted) throw searchAbortError();
  // 搜索执行单元自身限流，不建立第二条业务队列；满载仅失败当前工具。
  if (activeSearches >= 2)
    throw new Error(
      "Search capacity is busy; use fewer parallel searches and retry with a narrower path.",
    );
  activeSearches++;
  let memoryLease: Awaited<ReturnType<typeof runtimeMemoryBudget.acquire>> | undefined;
  try {
    memoryLease = await runtimeMemoryBudget.acquire("search-worker", {
      nodeOptions: process.env.NODE_OPTIONS,
    });
    const timeoutMs = ripgrepTimeoutMsForTests ?? SEARCH_TIMEOUT_MS;
    if (!ripgrepWorkerFactoryForTests && !options.forceWorker) {
      const native = await runNativeRipgrep(args.map(String), preopens["."]!, {
        signal: options.signal,
        timeoutMs,
      });
      if (native) return native;
    }
    return await runWorker(
      {
        args: args.map(String),
        preopens,
        maxOutputBytes: SEARCH_STDOUT_BYTES,
        maxStderrBytes: SEARCH_STDERR_BYTES,
      },
      options.signal,
      timeoutMs,
      memoryLease.heapMb,
    );
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new RipgrepRuntimeFailure(error);
  } finally {
    memoryLease?.release();
    activeSearches--;
  }
}
function createWorker(data: RipgrepWorkerData, heapMb: number): RipgrepWorker {
  if (ripgrepWorkerFactoryForTests) return ripgrepWorkerFactoryForTests(data);
  let source: string;
  if (typeof __LCODE_SEARCH_WORKER_SOURCE__ !== "undefined")
    source = __LCODE_SEARCH_WORKER_SOURCE__;
  else {
    // 原因：eval Worker 按项目 cwd 寻址；开发态也必须按适配器模块解析绝对入口。
    const require = createRequire(typeof __filename === "string" ? __filename : import.meta.url);
    const moduleUrl = pathToFileURL(require.resolve("ripgrep")).href;
    source =
      "const {parentPort,workerData}=require('node:worker_threads');import(" +
      JSON.stringify(moduleUrl) +
      ").then(({ripgrep})=>(" +
      executeRipgrepWorker.toString() +
      ")(ripgrep,workerData,parentPort)).catch(error=>parentPort.postMessage({type:'error',error:{name:error.name,message:error.message,code:error.code}}));";
  }
  // 原因：Agent 的全局 old-space flag 会覆盖线程 resourceLimits，必须从干净执行进程启动。
  return createBoundedWorker({ source, data, heapMb, maxMessageBytes: 32 * 1024 * 1024 });
}
function runWorker(
  data: RipgrepWorkerData,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  heapMb: number,
): Promise<SearchProcessResult> {
  if (signal?.aborted) return Promise.reject(searchAbortError());
  const worker = createWorker(data, heapMb);
  return new Promise((resolve, reject) => {
    let settled = false,
      termination: Promise<unknown> | undefined,
      progressBytes = 0;
    const progress: Buffer[] = [];
    const terminate = () => (termination ??= worker.terminate().catch(() => undefined));
    const finish = (work: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void terminate().then(work);
    };
    const abort = () => finish(() => reject(searchAbortError()));
    const timer = setTimeout(
      () =>
        finish(() =>
          resolve({
            code: 0,
            stdout: completeSearchLines(Buffer.concat(progress)),
            stderr: "",
            incompleteReason: "timeout",
          }),
        ),
      timeoutMs,
    );
    const message = (value: unknown) => {
      if (settled) return;
      // 原因：Worker 异常消息不能让主线程监听器抛错，所有失败只结束当前搜索。
      try {
        if (!value || typeof value !== "object")
          throw new Error("Search worker returned invalid output");
        const item = value as {
          type?: string;
          stdout?: Uint8Array;
          result?: SearchProcessResult;
          error?: { name?: string; message?: string; code?: string };
        };
        if (item.type === "progress" && item.stdout) {
          if (!(item.stdout instanceof Uint8Array))
            throw new Error("Search worker returned invalid progress");
          const chunk = Buffer.from(item.stdout);
          if (progressBytes + chunk.length > SEARCH_STDOUT_BYTES) {
            finish(() =>
              resolve({
                code: 0,
                stdout: completeSearchLines(Buffer.concat(progress)),
                stderr: "",
                incompleteReason: "output_limit",
              }),
            );
          } else {
            progress.push(chunk);
            progressBytes += chunk.length;
          }
        } else if (item.type === "result" && item.result) {
          if (
            typeof item.result.stdout !== "string" ||
            typeof item.result.stderr !== "string" ||
            !Number.isInteger(item.result.code) ||
            (item.result.incompleteReason !== undefined &&
              !["timeout", "output_limit", "candidate_limit"].includes(
                item.result.incompleteReason,
              ))
          ) {
            throw new Error("Search worker returned invalid result");
          }
          if (
            Buffer.byteLength(item.result.stdout) > SEARCH_STDOUT_BYTES ||
            Buffer.byteLength(item.result.stderr) > SEARCH_STDERR_BYTES
          ) {
            finish(() => reject(new Error("Search worker returned an oversized result")));
          } else finish(() => resolve(item.result!));
        } else
          finish(() =>
            reject(
              Object.assign(
                new Error(item.error?.message ?? "Search worker returned invalid output"),
                { name: item.error?.name ?? "Error", code: item.error?.code },
              ),
            ),
          );
      } catch (error) {
        finish(() => reject(error));
      }
    };
    if (worker.on) worker.on("message", message);
    else worker.once("message", message);
    worker.once("error", (error) => finish(() => reject(error)));
    worker.once("exit", (code) =>
      finish(() => reject(new Error("Search worker exited before returning a result: " + code))),
    );
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
