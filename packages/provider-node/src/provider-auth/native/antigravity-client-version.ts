import { waitForNetworkResult } from "../../network-request-lifecycle.js";
import { joinedSignal, type Fetcher } from "./common.js";

const manifestURL =
  "https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml";

/** 版本属于原 Google driver；公开 updater 请求不得携带账号凭据。 */
export class AntigravityClientVersion {
  private version = "2.29.0";
  private refreshAt = 0;
  private flight?: Promise<string>;
  constructor(
    private readonly request: Fetcher,
    private readonly lifetime: AbortSignal,
    private readonly now = Date.now,
  ) {}

  async read(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    this.lifetime.throwIfAborted();
    if (this.now() < this.refreshAt) return this.version;
    // 一个 caller 取消只退出自己的等待，不能取消其他 caller 共用的公开发现。
    this.flight ??= this.load().finally(() => {
      this.flight = undefined;
    });
    return waitForNetworkResult(this.flight, joinedSignal(signal, this.lifetime));
  }

  private async load(): Promise<string> {
    const signal = joinedSignal(this.lifetime, AbortSignal.timeout(5000));
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => {
      void reader?.cancel(signal.reason).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const response = await waitForNetworkResult(
        this.request(manifestURL, {
          headers: { "user-agent": "electron-builder" },
          redirect: "error",
          signal,
        }),
        signal,
        (late) => {
          void late.body?.cancel().catch(() => {});
        },
      );
      if (!response.ok || !response.body) {
        if (response.body) await waitForNetworkResult(response.body.cancel(), signal);
        throw new Error("Antigravity version manifest unavailable");
      }
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await waitForNetworkResult(reader.read(), signal);
        signal.throwIfAborted();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 65536) throw new Error("Antigravity version manifest too large");
        chunks.push(chunk.value);
      }
      const manifest = Buffer.concat(chunks).toString("utf8");
      const version = /^version:\s*['"]?(\d{1,5}\.\d{1,5}\.\d{1,5})['"]?\s*$/mu.exec(manifest)?.[1];
      if (!version) throw new Error("Invalid Antigravity version manifest");
      this.version = version;
      this.refreshAt = this.now() + 6 * 3600000;
    } catch {
      this.lifetime.throwIfAborted();
      // updater 故障不是授权失败；保留最近成功版本，有界退避后再发现。
      this.refreshAt = this.now() + 300000;
    } finally {
      signal.removeEventListener("abort", cancel);
      // 自定义网络层的 cancel 也可能卡住，清理必须受同一个发现期限约束。
      if (reader) await waitForNetworkResult(reader.cancel(), signal).catch(() => {});
      reader?.releaseLock();
    }
    return this.version;
  }
}
