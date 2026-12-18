import {
  CONCURRENCY_LIMIT_COOLDOWN_MS,
  isConcurrencyLimitResponse,
  readContentRefusalCode,
} from "@lcode/provider";
import { normalizeMonthlyQuotaResponse } from "./monthly-quota.js";

/** 结构化内容拒绝与 403 瞬态并发上限在账号状态更新前统一投影；原始状态与 body 保留。 */
export async function normalizeContentRefusalResponse(
  response: Response,
  channel?: string,
): Promise<Response> {
  if (response.status === 429) return normalizeMonthlyQuotaResponse(response);
  if (
    ![400, 403, 502].includes(response.status) ||
    (response.status === 403 &&
      channel === "factory" &&
      response.headers.get("x-factory-upstream-error"))
  )
    return response;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (
    response.status !== 403 &&
    contentType &&
    !contentType.includes("json") &&
    !contentType.includes("text/plain")
  )
    return response;
  const clone = response.clone(),
    reader = clone.body?.getReader();
  if (!reader) return response;
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 64 * 1024) return response;
      chunks.push(next.value);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const code = parsed !== undefined ? readContentRefusalCode(parsed) : undefined;
    if (
      code &&
      !(channel === "factory" && response.status === 403 && code !== "content_policy_rejected")
    ) {
      const headers = new Headers(response.headers);
      for (const key of ["content-length", "content-encoding", "transfer-encoding"])
        headers.delete(key);
      headers.set("content-type", "application/json");
      if (response.status !== 400) headers.set("x-lcode-upstream-status", String(response.status));
      headers.set("x-lcode-content-refusal", code);
      // 原始 body 与 code 保留，Host/Runner 按确定的请求拒绝结束，不能切换账号或冷却健康账号。
      void response.body?.cancel().catch(() => {});
      return new Response(text, { status: 400, headers });
    }
    // 原因：上游并发上限返回 403（如 Kimi Code access_terminated_error）不能进入永久封禁，统一投影为短冷却 429。
    if (response.status === 403 && isConcurrencyLimitResponse(403, parsed ?? text)) {
      const headers = new Headers(response.headers);
      for (const key of ["content-length", "content-encoding", "transfer-encoding"])
        headers.delete(key);
      headers.set("x-lcode-upstream-status", "403");
      headers.set("x-lcode-concurrency-limit", "true");
      if (!headers.has("x-lcode-rate-limit-scope")) headers.set("x-lcode-rate-limit-scope", "key");
      if (
        !headers.has("retry-after") &&
        !headers.has("retry-after-ms") &&
        !headers.has("x-lcode-quota-reset-at")
      ) {
        headers.set("retry-after", String(Math.ceil(CONCURRENCY_LIMIT_COOLDOWN_MS / 1000)));
      }
      void response.body?.cancel().catch(() => {});
      return new Response(text, { status: 429, headers });
    }
    return response;
  } catch {
    return response;
  } finally {
    // tee 的原分支还由插件消费，不能等待另一分支的 cancel 而死锁。
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
