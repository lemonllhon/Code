import {
  SESSION_ENTRY_SOURCE_CHECKOUT,
  type SessionId,
  type SessionStorePort,
} from "@lcode/contracts";
import {
  checkoutSchema,
  readSourceCheckout,
  type ProbeReporter,
  type SourceCheckout,
} from "./source-checkout-probe.js";
export type { SourceCheckout } from "./source-checkout-probe.js";

function describeCheckout(checkout: SourceCheckout): string {
  return checkout.kind === "branch"
    ? checkout.value.slice("refs/heads/".length)
    : `detached HEAD ${checkout.value.slice(0, 12)}`;
}

function isSameCheckout(a: SourceCheckout | null, b: SourceCheckout | null): boolean {
  return a?.kind === b?.kind && a?.value === b?.value;
}

export async function checkSourceCheckout(
  store: SessionStorePort | undefined,
  sessionID: SessionId,
  cwd: string,
  signal: AbortSignal,
  report?: ProbeReporter,
): Promise<SourceCheckout | null> {
  if (!store?.sessionEntries || !store.saveSessionEntry) return null;
  const selection = { sessionID, type: SESSION_ENTRY_SOURCE_CHECKOUT, limit: 1 };
  let [entry] = await store.sessionEntries(selection);
  const current = await readSourceCheckout(cwd, signal, { required: Boolean(entry), report });
  if (!current) return null;
  if (!entry) {
    signal.throwIfAborted();
    const now = Date.now();
    // 源目录 checkout 会被其它会话或外部 Git 改变。持久化首个检出事实，冷恢复时仍与同一引用核对。
    await store.saveSessionEntry({
      ...selection,
      id: `${sessionID}:source_checkout`,
      time: { created: now, updated: now },
      touchSession: false,
      data: current,
    });
    // 多连接同时执行共享许可时，读取 SQLite 保留的首条记录。
    [entry] = await store.sessionEntries(selection);
  }
  if (!entry) return current;
  const expected = checkoutSchema.parse(entry.data);
  if (!isSameCheckout(current, expected)) {
    throw Object.assign(
      new Error(
        `Git checkout changed from ${describeCheckout(expected)} to ${describeCheckout(current)}. This session uses ${describeCheckout(expected)}.`,
      ),
      { code: "SOURCE_CHECKOUT_CHANGED" },
    );
  }
  return current;
}

/**
 * 本会话持有源目录独占 writer permit 期间若由本轮自身切换了分支（例如用户让 Agent 执行 git switch），
 * 在释放 permit 前同步更新该会话的检出基准，避免本会话下一轮自锁；其他会话仍保留各自原基准。
 */
export async function syncSourceCheckoutAfterTurn(
  store: SessionStorePort | undefined,
  sessionID: SessionId,
  cwd: string,
  startedCheckout: SourceCheckout | null,
  signal: AbortSignal,
): Promise<void> {
  if (!store?.saveSessionEntry) return;
  const current = await readSourceCheckout(cwd, signal, { required: false });
  if (!current || isSameCheckout(current, startedCheckout)) return;
  signal.throwIfAborted();
  const now = Date.now();
  await store.saveSessionEntry({
    sessionID,
    type: SESSION_ENTRY_SOURCE_CHECKOUT,
    id: `${sessionID}:source_checkout`,
    time: { created: now, updated: now },
    touchSession: false,
    overwrite: true,
    data: current,
  });
}

/** 用户在当前会话主动切分支或显式确认在当前分支继续时，覆写该会话的源目录检出基准。 */
export async function adoptSourceCheckout(
  store: SessionStorePort | undefined,
  sessionID: SessionId,
  cwd: string,
  signal: AbortSignal,
  isCurrent?: () => boolean,
): Promise<string | null> {
  if (!store?.saveSessionEntry) return null;
  const current = await readSourceCheckout(cwd, signal, { required: true });
  if (!current) return null;
  signal.throwIfAborted();
  // Git 探测期间延迟订阅可能已换代或被其它命令激活，过期确认不能改写新一代基准。
  if (isCurrent && !isCurrent()) return null;
  const now = Date.now();
  await store.saveSessionEntry({
    sessionID,
    type: SESSION_ENTRY_SOURCE_CHECKOUT,
    id: `${sessionID}:source_checkout`,
    time: { created: now, updated: now },
    touchSession: false,
    overwrite: true,
    data: current,
  });
  return describeCheckout(current);
}
