import { modelWaitWorkSchema, type ModelWaitWork } from "@lcode/shared/lcode-protocol-v4";

export interface ModelWaitPreparation {
  start(requestId: string): void;
  cancel(requestId?: string): void;
}

/** 仅属于一次模型步骤。重试可以换请求，旧分片即使迟到也不能提交给新请求。 */
export function createModelWaitPreparation(options: {
  signal: AbortSignal;
  prepare: (signal: AbortSignal) => Promise<ModelWaitWork>;
  publish: (requestId: string, work: ModelWaitWork) => Promise<void>;
  onFailure?: () => void;
}): ModelWaitPreparation {
  let latest: string | undefined;
  let running: AbortController | undefined;
  let closed = false;
  function cancel(requestId?: string) {
    if (requestId !== undefined && requestId !== latest) return;
    // 有请求 ID 的终态只结束一次物理尝试；流交付或步骤退出后，不再接受迟到的 started。
    if (requestId === undefined) closed = true;
    running?.abort();
    running = undefined;
  }
  async function prepare(requestId: string, signal: AbortSignal) {
    if (signal.aborted) return;
    try {
      const work = await options.prepare(signal);
      if (signal.aborted || !Object.values(work).some((value) => value !== undefined)) return;
      const summary = modelWaitWorkSchema.safeParse(work);
      if (summary.success) await options.publish(requestId, summary.data);
    } catch {
      // 预计算或展示失败不能改变请求结果、触发重试或泄露文件内容。
      if (!signal.aborted) options.onFailure?.();
    }
  }
  return {
    start(requestId) {
      if (closed || !requestId || latest === requestId || options.signal.aborted) return;
      running?.abort();
      latest = requestId;
      running = new AbortController();
      const signal = AbortSignal.any([options.signal, running.signal]);
      // 先交还 provider 执行权；此处不阻塞网络、流事件及工具准入。
      setImmediate(() => void prepare(requestId, signal));
    },
    cancel,
  };
}
