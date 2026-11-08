import { resolve } from "node:path";
import {
  ClientCredentialsProvider,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type AuthProvider,
  type OAuthClientProvider,
} from "@modelcontextprotocol/client";
import type { McpServerConfig } from "@lcode/contracts";
import { OFFICIAL_MCP_AUTH_META_KEY } from "@lcode/shared";
import {
  createSharedLCodeCredentialStore,
  type SharedLCodeCredentialStore,
} from "../auth/shared-credentials.js";
import { buildMcpStdioEnv } from "./network.js";
import { createMcpCallRecoveryFetch } from "./call-recovery-fetch.js";
import { createCredentialKeyPrefix, type McpOAuthRuntimeOptions } from "./oauth.js";
import { createMcpOAuthTokenProvider } from "./oauth-provider.js";
import { ProcessTreeStdioClientTransport } from "./stdio-transport.js";
import { buildProjectMcpStdioEnv } from "./project-environment.js";
import {
  createOAuthAuthorizationStatus,
  isOfficialAuthConfig,
  resolveAuthorizationCodeOAuthConfig,
} from "./adapter-protocol.js";
import type { McpTransport } from "./adapter-types.js";

import type { McpAdapterOwner } from "./adapter-owner.js";

type McpTransportContext = Pick<
  McpAdapterOwner,
  | "workingDirectory"
  | "env"
  | "network"
  | "networkFetch"
  | "resolveOfficialStdioAuthMeta"
  | "createOfficialAuthFetch"
  | "createOAuthClientProvider"
  | "resolveCredentialStore"
  | "logger"
  | "clientName"
  | "credentialStore"
  | "mcpOAuth"
  | "updateCurrentRecordStatus"
>;

export async function createTransport(
  this: McpTransportContext,
  config: McpServerConfig,
  serverName: string,
  generation: number,
  _oauthAuthorizationTimeoutMs?: number,
  workingDirectory?: string,
  signal?: AbortSignal,
): Promise<{ transport: McpTransport }> {
  if (config.type === "stdio") {
    return {
      transport: new ProcessTreeStdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        cwd: config.cwd
          ? resolve(workingDirectory ?? this.workingDirectory ?? process.cwd(), config.cwd)
          : (workingDirectory ?? this.workingDirectory),
        env: config.projectEnvironment
          ? buildProjectMcpStdioEnv(
              buildMcpStdioEnv({ env: this.env, network: this.network }),
              config.projectEnvironment.overlay,
              process.platform,
              undefined,
              config.env,
            )
          : { ...buildMcpStdioEnv({ env: this.env, network: this.network }), ...config.env },
        ...(config.projectEnvironment
          ? { projectEnvironment: config.projectEnvironment, spawnSignal: signal }
          : {}),
        stderr: "pipe",
        ...(isOfficialAuthConfig(config) && config.official
          ? {
              requestMetaProvider: async () => {
                const authMeta = await this.resolveOfficialStdioAuthMeta(
                  serverName,
                  config,
                  signal,
                );
                return authMeta ? { [OFFICIAL_MCP_AUTH_META_KEY]: authMeta } : undefined;
              },
            }
          : {}),
      }),
    };
  }

  const url = new URL(config.url);
  const fetch = protectMcpEnvironmentHeaders(config, url.origin, this.networkFetch);
  const requestInit = resolveMcpRequestInit(config, this.env ?? process.env);
  if (config.type === "http") {
    const officialAuthFetch = this.createOfficialAuthFetch(config, serverName, generation);
    return {
      transport: new StreamableHTTPClientTransport(url, {
        // 官方鉴权路径下 authProvider 必为 undefined：不落 OAuth 凭据、
        // 不起 localhost 回调 server、401/403 不转授权流程。
        authProvider: this.createOAuthClientProvider(serverName, config),
        fetch: createMcpCallRecoveryFetch(officialAuthFetch ?? fetch ?? globalThis.fetch, {
          logger: this.logger,
          serverName,
        }),
        requestInit,
      }),
    };
  }

  return {
    transport: new SSEClientTransport(url, {
      authProvider: this.createOAuthClientProvider(serverName, config),
      fetch: createMcpCallRecoveryFetch(fetch ?? globalThis.fetch, {
        logger: this.logger,
        serverName,
      }),
      requestInit,
    }),
  };
}

function protectMcpEnvironmentHeaders(
  config: Exclude<McpServerConfig, { type: "stdio" }>,
  origin: string,
  baseFetch: typeof globalThis.fetch | undefined,
): typeof globalThis.fetch | undefined {
  const names = Object.keys(config.envHttpHeaders ?? {});
  if (config.bearerTokenEnvVar) names.push("authorization");
  if (!names.length) return baseFetch;
  const fetch = baseFetch ?? globalThis.fetch;
  return (input, init) => {
    const requestUrl = new URL(input instanceof Request ? input.url : input);
    if (requestUrl.origin === origin) return fetch(input, { ...init, redirect: "error" });
    // SDK 的 OAuth metadata/token 查询也可能复用 transport 的 RequestInit。
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    for (const name of names) headers.delete(name);
    return fetch(input, { ...init, headers });
  };
}

function resolveMcpRequestInit(
  config: Exclude<McpServerConfig, { type: "stdio" }>,
  env: NodeJS.ProcessEnv,
): RequestInit | undefined {
  const { bearerTokenEnvVar, envHttpHeaders } = config;
  if (!bearerTokenEnvVar && !Object.keys(envHttpHeaders ?? {}).length) {
    return config.headers ? { headers: config.headers } : undefined;
  }
  if (config.source?.kind === "plugin" || isOfficialAuthConfig(config)) {
    throw new Error("MCP environment credential references require user configuration");
  }
  const read = (name: string): string => {
    const value = Object.hasOwn(env, name) ? env[name] : undefined;
    // eslint-disable-next-line no-control-regex -- HTTP 请求头拒绝控制字符，同时错误中只保留变量名。
    if (!value?.trim() || /[^\x09\x20-\x7e\xa0-\xff]/.test(value)) {
      throw new Error(`MCP environment variable ${name} is missing or invalid for an HTTP header`);
    }
    return value;
  };
  const headers = new Headers(config.headers);
  for (const [header, variable] of Object.entries(envHttpHeaders ?? {})) {
    headers.set(header, read(variable));
  }
  if (bearerTokenEnvVar) headers.set("Authorization", `Bearer ${read(bearerTokenEnvVar)}`);
  // 自定义请求头不会像 Authorization 一样由 fetch 在跨源重定向时自动移除。
  return { headers, redirect: "error" };
}

/**
 * 运行期 auth provider。
 *
 * 过去这里对任何没有 Authorization header 的 HTTP/SSE MCP
 * 都创建一个完整 OAuth session——而 session 在返回前就 `listen(0)` 起了一个 callback server，
 * 即使凭据完全有效、根本不需要授权。同时完整 `OAuthClientProvider` 会让 401 走 SDK 的
 * `auth()`，绕过我们的 refresh 单飞锁。
 *
 * 现在 authorization_code 一律使用纯 AuthProvider：被动连接零 listener、零 discovery、零 DCR，
 * 交互授权只在 Phase 2 事务里发生。
 */
export function createOAuthClientProvider(
  this: McpTransportContext,
  serverName: string,
  config: McpServerConfig,
): AuthProvider | OAuthClientProvider | undefined {
  if (config.type === "stdio") return undefined;
  if (
    config.bearerTokenEnvVar ||
    Object.keys(config.envHttpHeaders ?? {}).some(
      (header) => header.toLowerCase() === "authorization",
    )
  )
    return undefined;
  // 官方鉴权与 OAuth 互斥：官方 MCP 的失败只能由 LCode 登录/套餐解决，
  // 交出任何 authProvider 都会让 401 误转成 MCP 授权流程。
  if (isOfficialAuthConfig(config)) return undefined;
  const authorizationCodeOAuthConfig = resolveAuthorizationCodeOAuthConfig(config);
  if (authorizationCodeOAuthConfig) {
    return createMcpOAuthTokenProvider({
      config: authorizationCodeOAuthConfig,
      credentialStore: this.resolveCredentialStore(),
      fetchFn: this.networkFetch,
      keyPrefix: createCredentialKeyPrefix(serverName, config.url, authorizationCodeOAuthConfig),
      ...(this.logger ? { logger: this.logger } : {}),
      serverName,
      serverUrl: config.url,
    });
  }
  if (config.oauth?.type === "client_credentials") {
    return new ClientCredentialsProvider({
      clientId: config.oauth.clientId,
      clientName: config.oauth.clientName ?? `${this.clientName}-${serverName}`,
      clientSecret: config.oauth.clientSecret,
      scope: config.oauth.scope,
    });
  }
  return undefined;
}

export function resolveCredentialStore(this: McpTransportContext): SharedLCodeCredentialStore {
  this.credentialStore ??= this.mcpOAuth?.credentialStore ?? createSharedLCodeCredentialStore();
  return this.credentialStore;
}

export function createAuthorizationCodeOAuthOptions(
  this: McpTransportContext,
  config: McpServerConfig,
  serverName: string,
  generation: number,
  oauthAuthorizationTimeoutMs?: number,
): McpOAuthRuntimeOptions | undefined {
  if (config.type === "stdio") return this.mcpOAuth;
  return {
    ...this.mcpOAuth,
    authorizationTimeoutMs: oauthAuthorizationTimeoutMs ?? this.mcpOAuth?.authorizationTimeoutMs,
    onAuthorizationRequired: async (context) => {
      this.updateCurrentRecordStatus(serverName, generation, {
        authorization: createOAuthAuthorizationStatus(context),
        status: "connecting",
      });
      await this.mcpOAuth?.onAuthorizationRequired?.(context);
    },
  };
}
