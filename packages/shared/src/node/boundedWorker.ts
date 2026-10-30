import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { BOUNDED_WORKER_BOOTSTRAP, BOUNDED_WORKER_COMMAND } from "./boundedWorkerBootstrap.mjs";
import { normalizeRuntimeHeapOptions } from "./runtimeHeapOptions.js";

export interface BoundedWorkerOptions {
  source?: string;
  moduleUrl?: string;
  data: unknown;
  heapMb: number;
  maxMessageBytes?: number;
}

/** 仅在调用时探测；Electron 不是 Node SEA，不要求其提供 SEA 专用内置模块。 */
export function resolveBoundedWorkerArguments(
  runtime: {
    electron?: string;
    getBuiltinModule?: typeof process.getBuiltinModule;
  } = { electron: process.versions.electron, getBuiltinModule: process.getBuiltinModule },
): string[] {
  // 根因：静态 node:sea 导入经 tsup 去前缀变成 sea，使 shared barrel 的消费者在加载期崩溃。
  const standalone = !runtime.electron && runtime.getBuiltinModule?.("node:sea")?.isSea() === true;
  return standalone ? [BOUNDED_WORKER_COMMAND] : ["-e", BOUNDED_WORKER_BOOTSTRAP];
}

/** 独立进程级堆上限不能被父进程 V8 flag 覆盖；保留 Worker 消息/错误/终止语义。 */
export function createBoundedWorker(options: BoundedWorkerOptions) {
  if (!Number.isInteger(options.heapMb) || options.heapMb < 1 || options.heapMb > 8192)
    throw new Error("Invalid bounded worker heap");
  if (
    options.maxMessageBytes !== undefined &&
    (!Number.isSafeInteger(options.maxMessageBytes) ||
      options.maxMessageBytes < 1 ||
      options.maxMessageBytes > 64 * 1024 * 1024)
  )
    throw new Error("Invalid bounded worker transfer budget");
  if ((options.source === undefined) === (options.moduleUrl === undefined))
    throw new Error("Bounded worker requires exactly one entry");
  const events = new EventEmitter();
  const child = spawn(process.execPath, resolveBoundedWorkerArguments(), {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_OPTIONS: normalizeRuntimeHeapOptions(process.env.NODE_OPTIONS, options.heapMb),
    },
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    serialization: "advanced",
  });
  let closed = false,
    terminating = false,
    stderr = "";
  const completion = Promise.withResolvers<number>();
  child.stderr?.on("data", (bytes: Buffer) => {
    stderr = (stderr + bytes.toString("utf8")).slice(-4096);
  });
  child.on("message", (message: unknown) => {
    if (closed || terminating || !message || typeof message !== "object") return;
    const frame = message as {
      kind?: string;
      value?: unknown;
      name?: string;
      message?: string;
      code?: string;
    };
    if (frame.kind === "online") {
      child.send(
        {
          version: 1,
          source: options.source,
          moduleUrl: options.moduleUrl,
          data: options.data,
          heapMb: options.heapMb,
          maxMessageBytes: options.maxMessageBytes ?? 8 * 1024 * 1024,
        },
        (error) => {
          if (error && !closed && !terminating) events.emit("error", error);
        },
      );
    } else if (frame.kind === "message") {
      // 字节预算在执行进程发送前检查，不能在 Agent 内再次构造整份巨大 JSON。
      events.emit("message", frame.value);
    } else if (frame.kind === "error") {
      events.emit(
        "error",
        Object.assign(
          new Error(String(frame.message ?? "Execution worker failed").slice(0, 2000)),
          { name: frame.name ?? "Error", code: frame.code },
        ),
      );
    }
  });
  child.once("error", (error) => {
    if (!terminating) events.emit("error", error);
  });
  const exited = (code: number | null) => {
    if (closed) return;
    closed = true;
    // 派生服务可能继承 stderr；根进程已退出就关闭诊断读端，不能等 EOF 卡住工具和租约。
    child.stderr?.destroy();
    completion.resolve(code ?? 1);
    if (!terminating && /heap out of memory|reached heap limit/i.test(stderr)) {
      events.emit(
        "error",
        Object.assign(new Error("Execution worker exhausted its isolated heap budget"), {
          code: "ERR_WORKER_OUT_OF_MEMORY",
        }),
      );
    }
    events.emit("exit", code ?? 1);
  };
  child.once("exit", exited);
  // spawn 失败没有 exit，close 仍负责结束同一份 completion。
  child.once("close", exited);
  return Object.assign(events, {
    terminate: async () => {
      if (!closed && !terminating) {
        terminating = true;
        child.kill("SIGKILL");
      }
      return await completion.promise;
    },
  });
}
