import { providerCheckinReplySchema } from "@lcode/shared";

/** 厂商 until 是活动窗口，message/signIn 不属于公开 DTO；不能直接 spread 穿过严格协议。 */
export function normalizePluginCheckinReply(value) {
  const reply = Object.fromEntries(
    ["outcome", "credit", "streak", "error", "validUntil", "effects"]
      .filter((key) => value?.[key] !== undefined)
      .map((key) => [key, value[key]]),
  );
  if (reply.outcome === "failed" && reply.error === undefined)
    reply.error = value?.signIn === "expired" ? "sign_in_required" : "request_failed";
  if (value?.until !== undefined && reply.validUntil === undefined) {
    if (
      typeof value.until !== "string" ||
      !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value.until)
    )
      throw new Error("Invalid check-in deadline");
    reply.validUntil = new Date(value.until).toISOString();
  }
  return providerCheckinReplySchema.parse(reply);
}
