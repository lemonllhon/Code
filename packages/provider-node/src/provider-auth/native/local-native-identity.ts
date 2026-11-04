import type { AuthGrant } from "../driver.js";
import { joinedSignal, json, record, text, type Fetcher } from "./common.js";
import { copilotUserIdentity, stableNativeAccountIdentity } from "./identity.js";

/** 使用原 driver 的网络入口证明变化后的只读客户端凭据，不自行提交账号。 */
export function verifyLocalNativeIdentity(request: Fetcher) {
  return async (grant: AuthGrant, signal: AbortSignal): Promise<AuthGrant> => {
    signal = joinedSignal(signal, AbortSignal.timeout(30_000));
    const channel = text(record(grant.localSource).channel);
    if (channel !== "gemini" && channel !== "copilot")
      throw new Error("Unsupported local identity");
    const host = text(grant.host).trim().toLowerCase() || "github.com";
    if (channel === "copilot" && host !== "github.com" && !/^[a-z0-9-]+\.ghe\.com$/.test(host))
      throw new Error("Unsupported GitHub host");
    const user = await json(
      request,
      channel === "gemini"
        ? "https://www.googleapis.com/oauth2/v2/userinfo"
        : `https://api.${host}/user`,
      {
        headers: {
          authorization: `${channel === "gemini" ? "Bearer" : "token"} ${grant.access}`,
          accept: "application/json",
        },
        signal,
      },
    );
    signal.throwIfAborted();
    if (channel === "copilot") return { ...grant, ...copilotUserIdentity(user, text(grant.host)) };
    const nativeSubjectId = text(user.id);
    return {
      ...grant,
      nativeSubjectId,
      identityKey: stableNativeAccountIdentity(channel, { nativeSubjectId }),
    };
  };
}
