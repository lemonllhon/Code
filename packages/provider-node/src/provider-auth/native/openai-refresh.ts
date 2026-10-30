import type { AuthGrant } from "../driver.js";
import type { LocalIO } from "./local-io.js";
import { NativeAccountRefresh } from "./account-refresh.js";
import { saveLocalCodex } from "./local.js";
import { jwt, number, ProviderRequestError } from "./common.js";

const REFRESH_EARLY_MS = 300_000;

/** OpenAI 的有效期、协议交换及 Codex 文件写回保持专用规则。 */
export class OpenAIRefresh extends NativeAccountRefresh {
  constructor(
    lifetime: AbortSignal,
    localIO: LocalIO,
    exchange: (grant: AuthGrant, signal: AbortSignal) => Promise<AuthGrant>,
  ) {
    super({
      lifetime,
      localIO,
      exchange,
      isFresh: (grant) =>
        Boolean(
          grant.access &&
          (grant.expires ?? (number(jwt(grant.access ?? "").exp) ?? 0) * 1000) >
            Date.now() + REFRESH_EARLY_MS,
        ),
      missingRefreshMessage: "ChatGPT sign-in has expired; sign in again",
      isPermanentFailure: (error) =>
        error instanceof ProviderRequestError &&
        [400, 401].includes(error.status) &&
        (["refresh_token_expired", "refresh_token_reused", "refresh_token_invalidated"].includes(
          error.code,
        ) ||
          (error.status === 400 && error.code === "invalid_grant")),
      afterCommit: (previous, next) => saveLocalCodex(previous, next, localIO),
    });
  }
}
