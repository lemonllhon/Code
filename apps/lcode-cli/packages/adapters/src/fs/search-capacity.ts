import { SEARCH_MAX_CONCURRENT, SEARCH_MAX_WAITING, searchAbortError } from "./search-bounds.js";

interface Waiter {
  grant(): void;
}

/** 仅拥有进程内搜索执行名额；等待者不持有内存预留或执行单元。 */
export class SearchCapacity {
  private active = 0;
  private readonly waiting: Waiter[] = [];

  constructor(
    private readonly maximum = SEARCH_MAX_CONCURRENT,
    private readonly maximumWaiting = SEARCH_MAX_WAITING,
  ) {}

  acquire(signal: AbortSignal | undefined, timeoutMs: number): Promise<(() => void) | undefined> {
    if (signal?.aborted) return Promise.reject(searchAbortError());
    if (timeoutMs <= 0) return Promise.resolve(undefined);
    if (this.active < this.maximum) return Promise.resolve(this.lease());
    if (this.waiting.length >= this.maximumWaiting)
      return Promise.reject(
        new Error("Search waiting capacity is busy; retry after current searches complete."),
      );
    return new Promise((resolve, reject) => {
      const remove = () => {
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        remove();
        reject(searchAbortError());
      };
      const waiter: Waiter = {
        grant: () => {
          remove();
          resolve(this.lease());
        },
      };
      const timer = setTimeout(() => {
        remove();
        resolve(undefined);
      }, timeoutMs);
      this.waiting.push(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  private lease(): () => void {
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.waiting[0]?.grant();
    };
  }
}
