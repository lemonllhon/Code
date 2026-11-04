import type { AuthChallenge, AuthGrant } from "../driver.js";
import {
  joinedSignal,
  json,
  postForm,
  ProviderRequestError,
  text,
  wait,
  type Fetcher,
} from "./common.js";
import { tokenGrant } from "./openai-grant.js";

const AUTH = "https://auth.openai.com";

/** 设备码属于原授权 attempt；这里只执行协议，持久化与代次提交仍由 Host 负责。 */
export async function codexDeviceChallenge(
  request: Fetcher,
  caller: AbortSignal,
  clientId: string,
  headers: Headers,
): Promise<AuthChallenge> {
  const controller = new AbortController();
  const signal = joinedSignal(caller, controller.signal, AbortSignal.timeout(15 * 60_000));
  const post = (path: string, body: Record<string, string>) =>
    json(request, AUTH + path, {
      method: "POST",
      headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  const code = await post("/api/accounts/deviceauth/usercode", { client_id: clientId });
  const device = text(code.device_auth_id),
    user = text(code.user_code) || text(code.usercode);
  if (!device || !user) throw new Error("ChatGPT returned no device code");
  const seconds = Number(code.interval);
  const interval = (Number.isFinite(seconds) && seconds > 0 ? Math.max(1, seconds) : 5) * 1000;
  let completion: Promise<AuthGrant> | undefined;
  return {
    url: AUTH + "/codex/device",
    instructions: `Enter code: ${user}`,
    method: "auto",
    cancel: () => controller.abort(),
    complete: () =>
      (completion ??= (async () => {
        for (;;) {
          await wait(interval, signal);
          let approved;
          try {
            approved = await post("/api/accounts/deviceauth/token", {
              device_auth_id: device,
              user_code: user,
            });
          } catch (error) {
            // 此端点的 403/404 是尚未确认；取消和其他端点的拒绝不能当作 pending。
            signal.throwIfAborted();
            if (error instanceof ProviderRequestError && [403, 404].includes(error.status))
              continue;
            throw error;
          }
          const authorization = text(approved.authorization_code),
            verifier = text(approved.code_verifier);
          if (!authorization || !verifier)
            throw new Error("ChatGPT returned an incomplete device approval");
          const token = await postForm(
            request,
            AUTH + "/oauth/token",
            {
              grant_type: "authorization_code",
              client_id: clientId,
              code: authorization,
              code_verifier: verifier,
              redirect_uri: AUTH + "/deviceauth/callback",
            },
            signal,
            headers,
          );
          // 自定义网络层可能忽略 signal，迟到成功也必须在原 attempt 取消后失效。
          signal.throwIfAborted();
          return tokenGrant(token, { type: "oauth" });
        }
      })()),
  };
}
