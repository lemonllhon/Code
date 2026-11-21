import { lcodeProtocolMethods, lcodeRuntimeCapabilitiesSchema } from "@lcode/shared";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

type Capabilities = ReturnType<typeof lcodeRuntimeCapabilitiesSchema.parse>;
const checks = new WeakMap<object, Promise<Capabilities>>();

/** Host 更新不代表远端 CLI 已更新；旧 CLI 会剥掉 Plan 字段，必须在发送前确认执行端。 */
export function ensureIndependentPlanSupport(
  client: Pick<LCodeProtocolClient, "request">,
): Promise<void> {
  return ensureCapability(client, "independentPlanState", "proto.independentPlanUnsupported");
}

export function ensurePromptInstructionSupport(
  client: Pick<LCodeProtocolClient, "request">,
): Promise<void> {
  return ensureCapability(client, "promptInstructions", "proto.promptInstructionUnsupported");
}

async function ensureCapability(
  client: Pick<LCodeProtocolClient, "request">,
  capability: "independentPlanState" | "promptInstructions",
  errorCode: string,
): Promise<void> {
  const cached = checks.get(client);
  const check =
    cached ??
    client.request(lcodeProtocolMethods.runtimeCapabilities, {}, lcodeRuntimeCapabilitiesSchema);
  if (!cached) checks.set(client, check);
  let result: Capabilities;
  try {
    result = await check;
  } catch (cause) {
    if (checks.get(client) === check) checks.delete(client);
    throw new Error(errorCode, { cause });
  }
  // 旧 CLI 可能剥掉创建或发送中的新字段。发送前显式确认，保留用户选中的方案语义。
  if (result[capability] !== true) throw new Error(errorCode);
}
