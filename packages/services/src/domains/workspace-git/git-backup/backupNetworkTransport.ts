import { createProviderNetworkTransport } from "@lcode/provider-node/network";
import type { BackupProxyPolicy } from "#src/domains/settings/backup/contract.js";

export interface BackupNetworkTransport {
  fetch: typeof globalThis.fetch;
  dispose(): void;
}

/**
 * 备份模块独立代理传输层：
 * - `default`（或未配置）沿用调用方注入的 `baseFetch` 或进程默认 `globalThis.fetch`；
 * - `direct` 强制直连（忽略环境代理）；
 * - `custom` 仅对云端备份请求使用指定 HTTP/HTTPS/SOCKS5 代理，不污染模型供应商与全局设置。
 */
export function createBackupNetworkTransport(options: {
  readProxy: () => Promise<BackupProxyPolicy | undefined>;
  baseFetch?: typeof globalThis.fetch;
}): BackupNetworkTransport {
  const transport = createProviderNetworkTransport(async () => {
    const proxy = await options.readProxy();
    if (proxy?.mode === "direct") {
      return { forceDirect: true };
    }
    if (proxy?.mode === "custom" && proxy.httpProxy?.trim()) {
      return {
        httpProxy: proxy.httpProxy.trim(),
        // 允许 HTTP 备份目标（如局域网 MinIO）走标准 forward proxy，HTTPS 自动使用 CONNECT 隧道。
        proxyTunnel: false,
      };
    }
    return {};
  });

  const backupFetch: typeof globalThis.fetch = async (input, init) => {
    const proxy = await options.readProxy();
    if (!proxy || proxy.mode === "default") {
      return (options.baseFetch ?? globalThis.fetch)(input, init);
    }
    return transport.fetch(input, init);
  };

  return {
    fetch: backupFetch,
    dispose() {
      transport.dispose();
    },
  };
}
