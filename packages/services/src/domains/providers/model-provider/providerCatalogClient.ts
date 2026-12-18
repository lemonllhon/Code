import {
  isApiKeyAccess,
  readOpenAIServiceTiers,
  resolveApiKeyAccessKeys,
  RateLimitWindow,
  readRateLimitHint,
  type ProviderConfigObject,
} from "@lcode/provider";
import { runProviderApiKeyProbe, type ProviderApiKeyProbeOptions } from "./providerApiKeyProbe.js";
import { ProviderResourceCleanup } from "./providerResourceCleanup.js";

export interface ProviderRemoteModelCatalog {
  readonly models: readonly string[];
  readonly serviceTiers?: Readonly<Record<string, readonly string[]>>;
  readonly outputTokenLimits?: Readonly<Record<string, number>>;
}

export interface ProviderApiKeyProbeResult {
  readonly keyId: string;
  readonly status: "valid" | "invalid" | "error";
  readonly message?: string;
}

export interface ProviderCatalogClient {
  dispose?(): void;
  disposeAndWait?(): Promise<void>;
  listModels(
    config: ProviderConfigObject,
    options?: { signal?: AbortSignal },
  ): Promise<ProviderRemoteModelCatalog>;
  probeApiKeys(
    config: ProviderConfigObject,
    keyIds?: readonly string[],
    options?: ProviderApiKeyProbeOptions,
  ): Promise<readonly ProviderApiKeyProbeResult[]>;
}

export function createProviderCatalogClient(
  transport: typeof globalThis.fetch = globalThis.fetch,
  resolveTransport: (config: ProviderConfigObject) => typeof globalThis.fetch = () => transport,
): ProviderCatalogClient {
  const windows = new Map<string, RateLimitWindow>();
  let disposed = false;
  const inflight = new Set<Promise<unknown>>();
  const cleanup = new ProviderResourceCleanup();
  let closing: Promise<void> | undefined,
    retryClose = false;
  const track = <T>(run: () => Promise<T>): Promise<T> => {
    if (disposed) return Promise.reject(new DOMException("Catalog client disposed", "AbortError"));
    const operation = run();
    inflight.add(operation);
    const settled = () => {
      inflight.delete(operation);
    };
    void operation.then(settled, settled);
    return operation;
  };
  const cancelBody = (response: Response, signal: AbortSignal) =>
    cleanup.retain(response, async () => {
      try {
        await response.body?.cancel(signal.reason);
      } catch (error) {
        if (!signal.aborted || error !== signal.reason) throw error;
      }
    });
  const windowFor = (url: string) => {
    if (disposed) throw new DOMException("Catalog client disposed", "AbortError");
    let window = windows.get(url);
    if (!window) {
      window = new RateLimitWindow();
      windows.set(url, window);
    }
    return window;
  };
  const dispose = () => {
    disposed = true;
    for (const window of windows.values()) window.dispose();
    windows.clear();
  };
  return {
    dispose,
    disposeAndWait() {
      if (closing) return closing;
      dispose();
      if (retryClose) {
        cleanup.retryFailed();
        retryClose = false;
      }
      closing = (async () => {
        await Promise.allSettled(inflight);
        await cleanup.drain();
      })();
      void closing.catch(() => {
        retryClose = true;
        closing = undefined;
      });
      return closing;
    },
    listModels(config, options) {
      return track(async () => {
        const transport = resolveTransport(config);
        const request = resolveCatalogRequest(config);
        const window = windowFor(request.url);
        const signal = options?.signal
          ? AbortSignal.any([window.signal, options.signal])
          : window.signal;
        const keys = resolveEnabledKeys(config);
        let lastAuthStatus: number | undefined;
        for (const key of keys) {
          await window.wait(signal);
          signal.throwIfAborted();
          const response = await transport(request.url, {
            method: "GET",
            headers: createCatalogHeaders(request.apiType, key.apiKey, config.api?.headers),
            signal,
          });
          if (signal.aborted) {
            await cancelBody(response, signal);
            signal.throwIfAborted();
          }
          if (response.status === 429) window.extend(readRateLimitHint(response.headers).delayMs);
          if (response.status === 401 || response.status === 403) {
            lastAuthStatus = response.status;
            await cancelBody(response, window.signal);
            continue;
          }
          if (!response.ok) {
            // 429 等非鉴权错误也要释放 body，不能在共同冷却期间占住连接槽。
            await cancelBody(response, window.signal);
            throw new Error(`模型目录请求失败: HTTP ${response.status}`);
          }
          let payload: unknown;
          try {
            payload = await response.json();
          } catch (error) {
            signal.throwIfAborted();
            // 代理/错误 API 地址可能返回 HTTP 200 HTML；JSON.parse 错误会夹带
            // 响应正文，统一转成可操作的协议诊断，不能把页面内容写入生产日志。
            if (error instanceof SyntaxError)
              throw new Error(
                `模型目录响应不是有效 JSON（HTTP ${response.status}），请检查供应商 API 地址或代理响应。`,
              );
            throw error;
          }
          signal.throwIfAborted();
          return parseRemoteModelCatalog(payload, request);
        }
        throw new Error(
          lastAuthStatus
            ? `所有已启用 API Key 均鉴权失败: HTTP ${lastAuthStatus}`
            : "没有可用于同步模型的 API Key",
        );
      });
    },

    probeApiKeys(config, keyIds, options) {
      return track(async () => {
        const transport = resolveTransport(config);
        const request = resolveCatalogRequest(config);
        const window = windowFor(request.url);
        const selected = new Set(keyIds?.map((id) => id.trim()).filter(Boolean));
        const keys = resolveApiKeyAccessKeys(requireApiKeyAccess(config)).filter(
          (key) => selected.size === 0 || selected.has(key.id),
        );
        return runProviderApiKeyProbe(
          keys,
          async (key, signal) => {
            const response = await transport(request.url, {
              method: "GET",
              headers: createCatalogHeaders(request.apiType, key.apiKey, config.api?.headers),
              signal,
            });
            if (response.status === 429) {
              const hint = readRateLimitHint(response.headers);
              // 缺省 429 已归入 provider 级；只处理 shared 会继续轮询同 endpoint 的其它 Key。
              if (hint.scope === "shared" || hint.scope === "provider")
                window.extend(hint.delayMs, hint.resetAt);
            }
            await cancelBody(response, signal);
            signal.throwIfAborted();
            if (response.ok) return { keyId: key.id, status: "valid" };
            if (response.status === 401 || response.status === 403) {
              return {
                keyId: key.id,
                status: "invalid",
                message: `HTTP ${response.status}`,
              };
            }
            return {
              keyId: key.id,
              status: "error",
              message: `HTTP ${response.status}`,
            };
          },
          {
            ...options,
            signal: options?.signal
              ? AbortSignal.any([options.signal, window.signal])
              : window.signal,
            beforeProbe: async (signal) => {
              await window.wait(signal);
              await options?.beforeProbe?.(signal);
            },
          },
        );
      });
    },
  };
}

function requireApiKeyAccess(config: ProviderConfigObject) {
  if (!isApiKeyAccess(config.access)) throw new Error("当前供应商不使用 API Key");
  return config.access;
}

function resolveEnabledKeys(config: ProviderConfigObject) {
  return resolveApiKeyAccessKeys(requireApiKeyAccess(config)).filter(
    (key) => key.enabled !== false,
  );
}

function resolveCatalogRequest(config: ProviderConfigObject): {
  readonly apiType: NonNullable<ProviderConfigObject["api"]>["type"];
  readonly url: string;
} {
  const apiType = config.api?.type;
  const baseUrl = config.api?.baseUrl?.trim();
  if (!apiType || !baseUrl) throw new Error("供应商 API 地址或协议不完整");
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/u, "");
  url.search = "";
  url.hash = "";
  url.pathname =
    apiType === "anthropic-messages" && !path.toLowerCase().endsWith("/v1")
      ? `${path}/v1/models`
      : `${path}/models`;
  return { apiType, url: url.toString() };
}

function createCatalogHeaders(
  apiType: NonNullable<ProviderConfigObject["api"]>["type"],
  apiKey: string,
  configuredHeaders?: Readonly<Record<string, string>> | null,
): Headers {
  const headers = new Headers({ Accept: "application/json" });
  if (apiType === "anthropic-messages") headers.set("anthropic-version", "2023-06-01");
  for (const [name, value] of Object.entries(configuredHeaders ?? {})) headers.set(name, value);
  // 目录和 Key 检测使用本次选中的凭据，配置请求头不能改变轮换结果。
  headers.set("Authorization", `Bearer ${apiKey}`);
  if (apiType === "anthropic-messages") headers.set("x-api-key", apiKey);
  return headers;
}

function parseRemoteModelCatalog(
  payload: unknown,
  { apiType, url }: ReturnType<typeof resolveCatalogRequest>,
): ProviderRemoteModelCatalog {
  if (!payload || typeof payload !== "object") throw new Error("模型目录响应格式无效");
  const record = payload as Record<string, unknown>;
  const items = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : null;
  if (!items) throw new Error("模型目录响应缺少模型列表");
  const catalogUrl = new URL(url);
  const ids = new Set<string>();
  const limits = new Map<string, number>();
  const tiers = new Map<string, readonly string[]>();
  for (const item of items) {
    const model = item && typeof item === "object" ? (item as Record<string, unknown>) : undefined;
    // 兼容 Gemini API `/v1beta/models` 的 `{ name: "models/..." }` 与 OpenAI 兼容列表的 `{ id: ... }`。
    const idValue = typeof item === "string" ? item : (model?.id ?? model?.name);
    const id = typeof idValue === "string" ? idValue.trim() : "";
    if (!id || isSystemOneOnly(id, model?.supported_endpoints, catalogUrl)) continue;
    ids.add(id);
    if (!model) continue;
    if (apiType !== "anthropic-messages") {
      // 同步过去只保留 ID 和输出上限，导致兼容网关声明的速度菜单不可用。
      const fields = [
        model.supported_service_tiers,
        model.service_tiers,
        model.additional_speed_tiers,
      ];
      if (fields.some(Array.isArray))
        tiers.set(id, Object.freeze(readOpenAIServiceTiers(tiers.get(id), ...fields)));
    }
    const route = model.top_provider as Record<string, unknown> | undefined;
    const field =
      apiType === "anthropic-messages"
        ? "max_tokens"
        : apiType === "openai-responses"
          ? "max_output_tokens"
          : "max_completion_tokens";
    // context_length 是输入/总窗口，不能当生成上限。网关同时公开模型和路由时遵守较紧的限制。
    const chatFallback =
      apiType === "openai-chat-completions" &&
      model[field] === undefined &&
      route?.[field] === undefined
        ? model.max_tokens
        : undefined;
    const candidates = [
      limits.get(id),
      model.maximum_output_length,
      model[field],
      route?.[field],
      chatFallback,
    ].filter(
      (value): value is number =>
        typeof value === "number" && Number.isSafeInteger(value) && value > 0,
    );
    if (candidates.length) limits.set(id, Math.min(...candidates));
  }
  return {
    models: Object.freeze([...ids]),
    ...(tiers.size ? { serviceTiers: Object.freeze(Object.fromEntries(tiers)) } : {}),
    ...(limits.size ? { outputTokenLimits: Object.freeze(Object.fromEntries(limits)) } : {}),
  };
}

function isSystemOneOnly(id: string, endpoints: unknown, url: URL): boolean {
  if (Array.isArray(endpoints) && endpoints.length) {
    // 明确声明聊天能力的混合模型仍走原探测。只有全部端点均为 SystemOne 才能确认不兼容。
    return endpoints.every(
      (endpoint: unknown) =>
        typeof endpoint === "string" && /(?:^|\/)systemone\/?$/iu.test(endpoint),
    );
  }
  // OpenCode 旧目录只给 ID。其 Jev 1.13 Free 只在 SystemOne 提供，不能走聊天请求。
  return (
    id === "jev-1.13-free" &&
    url.origin === "https://opencode.ai" &&
    /^\/(?:zen|inference(?:\/(?:openai|anthropic))?)\/v1\/models$/u.test(url.pathname)
  );
}
