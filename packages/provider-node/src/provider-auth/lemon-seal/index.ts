import { createHostApiNetworkTransport } from "../../provider-network.js";
import { AuthAuthorizationTracker } from "../authorization-tracker.js";
import type { AuthDriver, AuthDriverNetworkOptions, AuthMethod, AuthModel } from "../driver.js";
import { OpenAIAuthDriver } from "../native/openai.js";
import { createOwnedAuthDriver } from "../owned-driver.js";
import {
  type CodexOAuthSubset,
  LazySealedCoordinator,
  type LemonSealedDriverTestHooks,
} from "./coordinator.js";

export type { LemonSealedDriverTestHooks };

const ALLOWED_METHODS = new Set(["browser", "device"]);

/**
 * 创建过渡期内置 `plugin-lemon-codex` 的原生密封驱动。
 * - `methods()` 与 `authorize()` 零原生进程开销，直接复用受控 Codex 交互式 OAuth；
 * - 模型目录、额度与推理请求按需惰性拉起 `lcode-lemon-seal` 原生密封进程，并在 `dispose()` 时完整回收。
 */
export async function createLemonSealedAuthDriver(
  options?: AuthDriverNetworkOptions,
  testHooks?: LemonSealedDriverTestHooks,
): Promise<AuthDriver & { readonly sealPid?: number }> {
  const network =
    !testHooks?.oauth && options
      ? createHostApiNetworkTransport(options.resolveNetwork)
      : undefined;
  const tracker = new AuthAuthorizationTracker();
  const fetcher = tracker.fetch(network?.fetch ?? globalThis.fetch);
  const ownedCodex = testHooks?.oauth ? undefined : new OpenAIAuthDriver("codex", fetcher);
  const codex: CodexOAuthSubset = testHooks?.oauth?.codex ?? ownedCodex!;

  const coordinator = new LazySealedCoordinator(codex, options, testHooks);

  const owned = await createOwnedAuthDriver(
    async () => ({
      routingSingleAttempt: true as const,
      concurrentAccountRequests: true as const,
      hasActiveToolContinuation: () => coordinator.hasActiveToolContinuation,
      onToolContinuationIdle: (listener: () => void) =>
        coordinator.onToolContinuationIdle(listener),
      methods: async (): Promise<readonly AuthMethod[]> =>
        (await codex.methods()).filter((m) => ALLOWED_METHODS.has(m.id)),
      authorize: async (method, inputs, signal) => {
        if (!ALLOWED_METHODS.has(method)) {
          throw new Error("Choose an interactive authorization method");
        }
        return codex.authorize(method, inputs, signal);
      },
      modelCatalog: (context) =>
        coordinator.callUnary<{ models: readonly AuthModel[]; fallback?: boolean }>(
          "catalog",
          context,
        ),
      models: (context) => coordinator.callUnary<readonly AuthModel[]>("models", context),
      quota: (context) => coordinator.callUnary<unknown>("quota", context),
      fetch: (request, context) => coordinator.callFetch(request, context),
      dispose: () => coordinator.dispose(),
    }),
    {
      disposeAndWait: async () => {
        try {
          await coordinator.dispose();
        } finally {
          try {
            await ownedCodex?.dispose();
          } finally {
            await network?.disposeAndWait();
          }
        }
      },
    },
  );

  return {
    ...owned,
    get sealPid() {
      return coordinator.sealPid;
    },
    authorize: (method, inputs, signal, observe) =>
      tracker.authorize(() => owned.authorize(method, inputs, signal), observe),
  };
}
