/** 原生签到 hook 也必须有读取上限；只装饰当前 operation，不影响模型流或额度观察。 */
export function boundCheckinResponse(response, signal) {
  const clone = response.clone.bind(response);
  response.text = async () => {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    const abort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      for (;;) {
        signal.throwIfAborted();
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 1024 * 1024) throw new Error("Check-in response exceeded the supported size");
        chunks.push(next.value);
      }
      signal.throwIfAborted();
      return Buffer.concat(chunks).toString("utf8");
    } finally {
      signal.removeEventListener("abort", abort);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };
  response.json = async () => JSON.parse(await response.text());
  response.clone = () => boundCheckinResponse(clone(), signal);
  return response;
}
