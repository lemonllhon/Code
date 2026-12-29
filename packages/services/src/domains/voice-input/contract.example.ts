import type { IVoiceInputService } from "./contract.js";

/** 示例仅运行本地合成语音检测，不申请设备权限。 */
export async function probeFirstSelfHosted(service: IVoiceInputService) {
  const { channels } = await service.getSnapshot();
  const first = channels.find((channel) => channel.kind === "funasr");
  if (first) return service.probeChannel(first.id, first.configRevision);
  return undefined;
}
