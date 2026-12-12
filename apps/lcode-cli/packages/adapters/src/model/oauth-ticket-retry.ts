import { RoutingError } from "@lcode/provider";
import type { ModelRequestAuth } from "@lcode/contracts";
import { PROVIDER_OAUTH_TICKET_EXPIRY_HEADER, type RoutingFailureInfo } from "@lcode/shared";
import type { ClassifiedModelFailure } from "./failure-types.js";
import type { AiSdkModelTextRequest } from "./runner-runtime.js";
import type { ModelRunnerRetryState } from "./runner-request-state.js";

/** 只有已经绑定到 Host 票据的 SDK 请求才可证明尚未派发。 */
export function oauthTicketOrigin(auth: ModelRequestAuth | undefined): string | undefined {
  if (!auth?.baseURL || !auth.apiKey || auth.routingFeedback !== true) return undefined;
  const url = URL.parse(auth.baseURL);
  if (
    url?.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.port &&
    url.pathname === "/v1" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  )
    return url.origin;
  return undefined;
}

class ExpiredOAuthTicketError extends RoutingError {
  readonly statusCode = 409;
  readonly responseStatus = this.statusCode;

  constructor(routing: RoutingFailureInfo) {
    super("attempt-expired", routing);
  }
}

export function readExpiredOAuthTicket(
  response: Response,
  routing: RoutingFailureInfo,
  boundOrigin: string | undefined,
  requestUrl: string,
): RoutingError | undefined {
  if (
    boundOrigin &&
    URL.parse(requestUrl)?.origin === boundOrigin &&
    !response.redirected &&
    (!response.url || URL.parse(response.url)?.origin === boundOrigin) &&
    response.status === 409 &&
    response.headers.get(PROVIDER_OAUTH_TICKET_EXPIRY_HEADER) === "1" &&
    routing.code === "attempt-expired" &&
    routing.phase === "admission" &&
    routing.dispatch === "unsent"
  )
    return new ExpiredOAuthTicketError(routing);
  return undefined;
}

export function isExpiredOAuthTicket(error: unknown): boolean {
  return error instanceof ExpiredOAuthTicketError;
}

export function prepareOAuthTicketRetry(input: {
  error: unknown;
  failure: ClassifiedModelFailure;
  request: AiSdkModelTextRequest;
  retryState: Pick<ModelRunnerRetryState, "oauthTicketReissued">;
  outputCommitted?: boolean;
}): void {
  if (
    !isExpiredOAuthTicket(input.error) ||
    input.request.abortSignal?.aborted ||
    input.outputCommitted ||
    !input.request.refreshRuntimeHeadersBeforeAttempt
  )
    return;
  if (input.retryState.oauthTicketReissued) {
    // workflow 的无上限瞬态策略也必须在第二次过期后收口。
    input.failure.retryBudgetExhausted = true;
    return;
  }
  input.retryState.oauthTicketReissued = true;
  input.failure.retryable = true;
}
