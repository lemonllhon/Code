import { readFile } from "node:fs/promises";
import { getCACertificates, rootCertificates } from "node:tls";
import { Agent, ProxyAgent, type Dispatcher } from "undici";
import { createSocksNetworkDispatcher } from "./socks-network-dispatcher.js";
import { createNegotiatingPool } from "./network-http2-client.js";
import type { NetworkDiagnostics } from "./network-diagnostics.js";

function mergeHostApiCaCertificates(
  customCa: string,
  defaultCa: readonly string[] = rootCertificates,
): string[] {
  // Node 的 tls.ca 会替换而不是追加默认根证书。只传企业代理 CA 会让未被
  // 中间人重签的公网证书失去信任链，因此必须同时保留 Node 默认根证书。
  return [...defaultCa, customCa];
}

export async function createHostNetworkDispatcher(
  route: { kind: "direct" } | { kind: "proxy"; proxyUrl: string },
  caCertPath: string | undefined,
  proxyTunnel?: boolean,
  http2?: "disabled" | "negotiate",
  observe?: NetworkDiagnostics["connection"],
  systemCa?: readonly string[],
): Promise<Dispatcher> {
  const allowH2 = http2 === "negotiate";
  const customCa = caCertPath ? await readFile(caCertPath, "utf8") : undefined;
  // 中文依据：浏览器已信任的企业/开发 CA 不一定在 Node 的 Mozilla 列表内；按 owner 选择合并系统信任。
  // 显式 ca 会替换默认源，必须同时保留 default（含 NODE_EXTRA_CA_CERTS），且继续验证域名和链。
  const ca = systemCa
    ? [...getCACertificates("default"), ...systemCa, ...(customCa ? [customCa] : [])]
    : customCa
      ? mergeHostApiCaCertificates(customCa)
      : undefined;
  if (route.kind === "proxy") {
    const url = new URL(route.proxyUrl);
    if (url.protocol === "socks5:")
      return createSocksNetworkDispatcher(route.proxyUrl, ca, allowH2, observe);
    return new ProxyAgent({
      allowH2,
      h2Options: { maxConcurrentStreams: 8 },
      ...(allowH2 ? { factory: createNegotiatingPool(observe) } : {}),
      connections: 8,
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 120_000,
      headersTimeout: 600_000,
      bodyTimeout: 0,
      // Undici 8 的 HTTP 默认改为 forward；Host 既有 CONNECT 契约必须显式保留。
      proxyTunnel: proxyTunnel !== false,
      uri: route.proxyUrl,
      ...(url.username || url.password
        ? {
            token: `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString("base64")}`,
          }
        : {}),
      proxyTls: { ...(ca ? { ca } : {}), allowH2: false },
      // 隧道内目标 connector 不继承 allowH2，必须单独设置 ALPN。
      requestTls: { ...(ca ? { ca } : {}), allowH2 },
    });
  }
  return new Agent({
    allowH2,
    h2Options: { maxConcurrentStreams: 8 },
    ...(allowH2 ? { factory: createNegotiatingPool(observe) } : {}),
    connections: 8,
    keepAliveTimeout: 30_000,
    keepAliveMaxTimeout: 120_000,
    headersTimeout: 600_000,
    bodyTimeout: 0,
    connect: ca ? { ca } : undefined,
  });
}

export function isNetworkDispatcherClosed(dispatcher: Dispatcher): boolean {
  const state = dispatcher as { closed?: unknown; destroyed?: unknown };
  return state.closed === true || state.destroyed === true;
}

export function isClosedNetworkDispatcherError(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<object>();
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (code === "UND_ERR_CLOSED" || code === "UND_ERR_DESTROYED") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
