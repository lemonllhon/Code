import type {
  AuthChallenge,
  AuthDriver,
  AuthGrant,
  AuthImportEntry,
  AuthMethod,
  AuthModel,
  AuthDriverNetworkOptions,
} from "./driver.js";
import { PluginWorkerTransport } from "./plugins/transport.js";
import type { ProviderCheckinReply } from "@lcode/shared";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";

const channels = new Set([
  "aws-quick",
  "antigravity-cli",
  "bigmodel",
  "zai",
  "cline",
  "commandcode-plan",
  "cursor",
  "devin",
  "dumate",
  "factory",
  "grok",
  "kiro",
  "minimax-code",
  "minimax-code-global",
  "mimo-app",
  "qoder",
  "qoder-cn",
  "qoder-team",
  "trae-cn",
  "trae-global",
  "workbuddy",
  "workbuddy-ai",
  "zed",
  "opencode-zen-free",
]);
const aliases: Readonly<Record<string, string>> = {
  zcode: "zai",
  mimo: "mimo-app",
  commandcode: "commandcode-plan",
  "zen-free": "opencode-zen-free",
};
const AGY_SIGN_IN_REQUIRED = "OAUTH_AGY_SIGN_IN_REQUIRED";

function isAgySignInExpired(channel: string, error: unknown): boolean {
  return (
    channel === "antigravity-cli" && (error as { signIn?: unknown } | null)?.signIn === "expired"
  );
}

interface WorkerChallenge {
  challengeId: number;
  url?: string;
  instructions?: string;
  method: "auto" | "code";
  canPasteCallback?: boolean;
  suppressAutoOpen?: boolean;
  batch?: boolean;
}

/** Fixed, bundled providers only. Every returned driver owns a separate worker/account. */
export async function createPluginAuthDriver(
  channelId: string,
  options?: AuthDriverNetworkOptions,
): Promise<AuthDriver | null> {
  return createDriver(channelId, undefined, undefined, undefined, options);
}

/** Internal deterministic tests redirect every fetch to a local fixture server. */
export function createPluginAuthFixtureDriver(
  channelId: string,
  fixtureOrigin: string,
  fixtureH2Origin?: string,
  fixtureLocalHome?: string,
  options?: AuthDriverNetworkOptions,
): AuthDriver | null {
  const url = new URL(fixtureOrigin);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Fixture transport must use an HTTP loopback server");
  }
  if (fixtureH2Origin) {
    const h2 = new URL(fixtureH2Origin);
    if (h2.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(h2.hostname))
      throw new Error("Fixture HTTP/2 transport must use an HTTP loopback server");
  }
  return createDriver(channelId, url.origin, fixtureH2Origin, fixtureLocalHome, options);
}

function createDriver(
  channelId: string,
  fixtureOrigin?: string,
  fixtureH2Origin?: string,
  fixtureLocalHome?: string,
  options?: AuthDriverNetworkOptions,
): AuthDriver | null {
  // 旧账号和调用方仍可使用已发布 ID；Worker 只拥有规范渠道，避免分裂会话边界。
  const canonical = normalizeProviderAuthChannelId(channelId);
  const channel = aliases[canonical] ?? canonical;
  if (!channels.has(channel)) return null;
  const worker = new PluginWorkerTransport(
    channel,
    fixtureOrigin,
    fixtureH2Origin,
    fixtureLocalHome,
    options,
  );
  return {
    routingSingleAttempt: true,
    hasActiveToolContinuation: () => worker.hasActiveToolContinuation(),
    onToolContinuationIdle: (listener) => worker.onToolContinuationIdle(listener),
    onToolContinuationDiagnostic: (listener) => worker.onToolContinuationDiagnostic(listener),
    methods: () => worker.call<readonly AuthMethod[]>("methods"),
    async authorize(methodId, inputs, signal, observe): Promise<AuthChallenge> {
      const challenge = await worker.call<WorkerChallenge>(
        "authorize",
        { methodId, inputs },
        undefined,
        signal,
        true,
        undefined,
        observe,
      );
      const cancel = () => {
        worker.cancelChallenge(challenge.challengeId);
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) {
        cancel();
        throw new DOMException("Authorization cancelled", "AbortError");
      }
      let completed = false;
      const complete = async <T>(operation: string, code?: string): Promise<T> => {
        if (completed) throw new Error("Authorization attempt already completed");
        completed = true;
        try {
          return await worker.call<T>(
            operation,
            { challengeId: challenge.challengeId, code },
            undefined,
            signal,
            true,
            undefined,
            observe,
          );
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      };
      return {
        url: challenge.url,
        instructions: challenge.instructions,
        method: challenge.method,
        ...(challenge.canPasteCallback ? { canPasteCallback: true } : {}),
        ...(challenge.suppressAutoOpen ? { suppressAutoOpen: true } : {}),
        complete: (code) => complete<AuthGrant>("complete", code),
        ...(challenge.canPasteCallback
          ? {
              submitCallback: (value: string) =>
                worker.call<void>(
                  "submitCallback",
                  { challengeId: challenge.challengeId, code: value },
                  undefined,
                  signal,
                  true,
                  undefined,
                  observe,
                ),
            }
          : {}),
        ...(challenge.batch
          ? { completeMany: () => complete<readonly AuthImportEntry[]>("completeMany") }
          : {}),
        cancel() {
          signal.removeEventListener("abort", cancel);
          cancel();
        },
      };
    },
    models: (context) => worker.call<readonly AuthModel[]>("models", {}, context),
    modelCatalog: (context) =>
      worker.call<{ models: readonly AuthModel[]; fallback?: boolean }>(
        "modelCatalog",
        {},
        context,
      ),
    async fetch(request, context) {
      try {
        return await worker.fetch(request, context);
      } catch (error) {
        if (!isAgySignInExpired(channel, error)) throw error;
        request.signal.throwIfAborted();
        context?.signal?.throwIfAborted();
        // 身份校验拒绝在派发 ACP 前抛出。转为明确的 401，让账号调度沿正常响应路径处理，避免同一授权按 502 重试。
        return Response.json(
          {
            type: "error",
            error: {
              type: "authentication_error",
              code: AGY_SIGN_IN_REQUIRED,
              message:
                'Reconnect Antigravity CLI in provider settings. Choose "Add another Google account" and sign in with the original Google account.',
              retryable: false,
            },
          },
          { status: 401, headers: { "x-lcode-driver-error-code": AGY_SIGN_IN_REQUIRED } },
        );
      }
    },
    async quota(context) {
      try {
        return await worker.call<unknown>(
          "quota",
          { printOnly: context.quotaPrintOnly === true },
          context,
        );
      } catch (error) {
        if (!isAgySignInExpired(channel, error)) throw error;
        context.signal?.throwIfAborted();
        // 已由原 Worker 上报过期状态，此处只投影固定提示，保留其他额度异常的原处理。
        return { windows: [], error: "agy_sign_in_required" };
      }
    },
    ...([
      "dumate",
      "workbuddy",
      "workbuddy-ai",
      "trae-cn",
      "minimax-code",
      "minimax-code-global",
      "qoder",
      "qoder-cn",
      "qoder-team",
      "zai",
      "bigmodel",
    ].includes(channel)
      ? {
          checkin: (context: import("./driver.js").AuthDriverContext) =>
            worker.call<ProviderCheckinReply>("checkin", {}, context),
        }
      : {}),
    dispose: () => worker.dispose(),
  };
}
