import { createHash } from "node:crypto";
import { createConnection, isIP } from "node:net";
import {
  isApiKeyAccess,
  resolveApiKeyAccessKeys,
  type Provider,
  type ProviderConfigObject,
} from "@lcode/provider";
import {
  resolveHostProxyForUrl,
  resolveProviderNetworkOptions,
  type HostApiNetworkOptions,
} from "@lcode/provider-node";
import {
  resolveOfficialCodingPlanGatewayUrl,
  withOpenRouterAttributionHeaders,
  type ProviderApiRelayTarget,
} from "@lcode/shared";
import { isGptImageModelId } from "@lcode/shared/model-config";

export interface DesktopApiKeyRelay {
  canRoute(target: ProviderApiRelayTarget): Promise<boolean>;
  send(target: ProviderApiRelayTarget, request: Request, keyId?: string): Promise<Response>;
}

const modelPaths = {
  "anthropic-messages": "/messages",
  "openai-responses": "/responses",
  "openai-chat-completions": "/chat/completions",
};

export function createDesktopApiKeyRelay(options: {
  readProvider(id: string): Promise<Provider | undefined>;
  readDefaultNetwork(): Promise<HostApiNetworkOptions>;
  readGatewayOrigin?(): Promise<string>;
  send(options: HostApiNetworkOptions, url: URL, init: RequestInit): Promise<Response>;
}): DesktopApiKeyRelay {
  async function resolve(target: ProviderApiRelayTarget) {
    const provider = await options.readProvider(target.providerId);
    if (
      !provider ||
      provider.providerId !== target.providerId ||
      !isApiKeyAccess(provider.config.access) ||
      provider.config.api.type !== target.protocol ||
      isGptImageModelId(target.modelId) ||
      !provider.models.some((model) => model.modelId === target.modelId && model.config.enabled)
    )
      return;
    const { api, access } = provider.config;
    const endpoint = modelUrl(api.baseUrl, api.type);
    if (!endpoint || endpointKey(api.baseUrl) !== target.endpointKey) return;
    const gateway = resolveOfficialCodingPlanGatewayUrl(endpoint.href, process.env);
    const url = gateway.viaGateway
      ? new URL(
          resolveOfficialCodingPlanGatewayUrl(
            endpoint.href,
            process.env,
            await options.readGatewayOrigin?.(),
          ).url,
        )
      : endpoint;
    const network = resolveProviderNetworkOptions(
      provider.config.network,
      await options.readDefaultNetwork(),
    );
    const proxy = resolveHostProxyForUrl(url, network);
    if (proxy.kind === "invalid") return;
    const proxyLoopback = proxy.kind === "proxy" ? loopbackSocket(proxy.proxyUrl) : undefined;
    if (target.legacyProxyKey && target.legacyProxyKey !== proxyLoopback?.key) return;
    if (!loopbackSocket(url) && !proxyLoopback) return;
    return {
      api,
      access,
      url,
      gateway: gateway.viaGateway,
      network: { ...network, proxyTunnel: false },
    };
  }
  return {
    async canRoute(target) {
      return Boolean(await resolve(target));
    },
    async send(target, request, keyId) {
      const resolved = await resolve(target);
      if (!resolved) throw new Error("Desktop API model route unavailable");
      request.signal.throwIfAborted();
      const configuredKeys = resolveApiKeyAccessKeys(resolved.access);
      const keys = configuredKeys.filter((key) => key.enabled !== false);
      const key = keyId
        ? keys.find((configured) => configured.id === keyId)
        : keys.length === 1
          ? keys[0]
          : undefined;
      if (!key && (configuredKeys.length > 0 || keyId))
        throw new Error("Desktop API Key unavailable");
      const headers = new Headers(request.headers);
      for (const [name, value] of Object.entries(
        withOpenRouterAttributionHeaders({}, resolved.api.baseUrl),
      )) {
        headers.set(name, value);
      }
      for (const [name, value] of Object.entries(resolved.api.headers ?? {}))
        headers.set(name, value);
      if (resolved.gateway) headers.delete("host");
      if (key) {
        headers.set("authorization", `Bearer ${key.apiKey}`);
        if (target.protocol === "anthropic-messages") headers.set("x-api-key", key.apiKey);
      }
      return options.send(resolved.network, resolved.url, {
        method: "POST",
        headers,
        body: await request.arrayBuffer(),
        signal: request.signal,
        redirect: "error",
      });
    },
  };
}

export function modelUrl(
  base: string,
  protocol: ProviderApiRelayTarget["protocol"],
): URL | undefined {
  const url = URL.parse(base);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
  let path = url.pathname.replace(/\/+$/u, "");
  if (protocol === "anthropic-messages" && !path.toLowerCase().endsWith("/v1")) path += "/v1";
  url.pathname = path + modelPaths[protocol];
  return url;
}

export function endpointKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function loopbackSocket(value: string | URL) {
  const url = typeof value === "string" ? URL.parse(value) : value;
  if (!url) return;
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (host !== "localhost" && host !== "::1" && !(isIP(host) === 4 && host.startsWith("127.")))
    return;
  const port = Number(
    url.port || (url.protocol === "https:" ? 443 : url.protocol === "socks5:" ? 1080 : 80),
  );
  return { host, port, key: endpointKey(`${url.protocol}//${host}:${port}`) };
}

export async function prepareRemoteApiRelayTarget(input: {
  provider: Provider | undefined;
  modelId: string;
  configuredNetwork: ProviderConfigObject["network"];
  readDefaultNetwork(): Promise<HostApiNetworkOptions>;
  refused?: typeof remoteLoopbackRefused;
}): Promise<ProviderApiRelayTarget | undefined> {
  const { provider, modelId, configuredNetwork } = input;
  if (
    !provider ||
    !isApiKeyAccess(provider.config.access) ||
    isGptImageModelId(modelId) ||
    !provider.models.some((model) => model.modelId === modelId && model.config.enabled)
  )
    return;
  const { api } = provider.config;
  const url = modelUrl(api.baseUrl, api.type);
  if (!url) return;
  const target = {
    providerId: provider.providerId,
    modelId,
    protocol: api.type,
    endpointKey: endpointKey(api.baseUrl),
  };
  if (!configuredNetwork) return target;
  if (configuredNetwork.mode === "direct") return;
  const defaults = await input.readDefaultNetwork();
  if (configuredNetwork.mode === "default" && !defaults.httpProxy?.trim()) return target;
  const proxy = resolveHostProxyForUrl(
    url,
    resolveProviderNetworkOptions(
      configuredNetwork.mode === "default" ? configuredNetwork : provider.config.network,
      defaults,
    ),
  );
  const loopback = proxy.kind === "proxy" && loopbackSocket(proxy.proxyUrl);
  if (!loopback || !(await (input.refused ?? remoteLoopbackRefused)(loopback))) return;
  return { ...target, legacyProxyKey: loopback.key };
}

/** 旧配置无法区分显式远端选择和历史同步。只接受远端的真实连接拒绝，超时和其它失败保留原出口。 */
export function remoteLoopbackRefused(
  address: NonNullable<ReturnType<typeof loopbackSocket>>,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: address.host, port: address.port });
    const finish = (refused: boolean) => {
      socket.destroy();
      resolve(refused);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(false));
    socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code === "ECONNREFUSED"));
  });
}
