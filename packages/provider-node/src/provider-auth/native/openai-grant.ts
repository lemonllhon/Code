import type { AuthGrant } from "../driver.js";
import { openAIIdentity } from "./identity.js";
import { expires, jwt, record, text, type Json } from "./common.js";

export type OpenAIChannel = "codex" | "chatgpt-api";

/** 浏览器、设备码和刷新共用同一身份归一化，避免新增授权方式建立第二条提交规则。 */
export function tokenGrant(
  token: Json,
  previous: AuthGrant,
  channel: OpenAIChannel = "codex",
): AuthGrant {
  const access = text(token.access_token);
  if (!access) throw new Error("The provider returned no access token");
  const identity = jwt(text(token.id_token));
  const auth = record(identity["https://api.openai.com/auth"]);
  return openAIIdentity(
    {
      ...previous,
      type: "oauth",
      access,
      refresh: text(token.refresh_token) || previous.refresh,
      expires: expires(token),
      accountId:
        text(auth.chatgpt_account_id) || previous.accountId || text(identity.sub) || undefined,
      email: text(identity.email) || previous.email,
      plan: text(auth.chatgpt_plan_type) || previous.plan,
    },
    text(token.id_token) || text(previous.idToken),
    channel,
  );
}
