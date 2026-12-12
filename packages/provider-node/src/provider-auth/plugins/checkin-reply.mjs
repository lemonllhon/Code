import { providerCheckinReplySchema } from "@lcode/shared";

/** 厂商 until 是活动窗口，message/signIn 不属于公开 DTO；不能直接 spread 穿过严格协议。 */
export function normalizePluginCheckinReply(value, channel) {
  const reply = Object.fromEntries(
    ["outcome", "credit", "streak", "error", "validUntil", "effects"]
      .filter((key) => value?.[key] !== undefined)
      .map((key) => [key, value[key]]),
  );
  // 原生 hook 的 RuntimeMissing 不是活动资格拒绝，公开回复只保留有限依赖错误码。
  if (
    ["qoder", "qoder-cn", "qoder-team"].includes(channel) &&
    value?.outcome === "ineligible" &&
    /^Qoder(?: CN)? check-in: device identity runtime not found\b/.test(value?.message ?? "")
  ) {
    reply.outcome = "failed";
    reply.error = "dependency_required";
  }
  // MiniMax 原始异常可含账号信息。只允许已知状态/领取阶段和厂商 HTTP/业务数字码离开 Worker。
  if (["minimax-code", "minimax-code-global"].includes(channel) && reply.outcome === "failed") {
    const detail = /^check-in (status|claim): (?:HTTP (\d{3})|status (\d{1,10}))\b/.exec(
      value?.message ?? "",
    );
    if (detail)
      reply.vendorFailure = {
        stage: detail[1],
        code: String(detail[2] ?? detail[3]),
        source: detail[2] ? "http" : "vendor",
      };
  }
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
