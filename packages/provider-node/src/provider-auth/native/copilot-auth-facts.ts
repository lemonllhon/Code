import type { AuthDriverContext } from "../driver.js";
import { json, ProviderRequestError, type Fetcher } from "./common.js";

/** 只消费 GitHub 账号/交换端点的授权事实，模型拒绝仍归原 Runner。 */
export async function readCopilotAuthFacts(
  request: Fetcher,
  context: AuthDriverContext,
  url: string,
  init: RequestInit,
  renewed = false,
) {
  // 请求开始即固定原 Host CAS；旧额度读取不能把重新授权的账号标为失效或恢复。
  const report = context.captureSignInReport?.() ?? context.reportSignIn?.bind(context);
  let data;
  try {
    data = await json(request, url, init);
  } catch (error) {
    if (!init.signal?.aborted && error instanceof ProviderRequestError && error.status === 401)
      await report?.("expired");
    throw error;
  }
  if (renewed) await report?.("renewed");
  return data;
}
