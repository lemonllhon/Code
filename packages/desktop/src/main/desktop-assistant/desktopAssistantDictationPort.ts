import { randomUUID } from "node:crypto";
import type { IVoiceInputService } from "@lcode/services";
import type { DesktopAssistantDictationPort } from "./desktopAssistantDictationRelay.js";
import {
  mapVoiceDictationEvent,
  type DesktopAssistantDictationForwardEvent,
} from "./desktopAssistantHostBridgeHelpers.js";

type VoiceChannel = Pick<
  IVoiceInputService,
  "onDidDictation" | "startDictation" | "pushAudio" | "finishDictation" | "cancelDictation"
>;

/** 只在当前 Local Host 连接内转换语音请求 ID，录音资格与帧顺序由 Main 中继统一管理。 */
export function createDesktopAssistantDictationPort(
  service: VoiceChannel,
  onEvent?: (event: DesktopAssistantDictationForwardEvent) => void,
) {
  let current: { attemptId: string; hostId: string } | undefined;
  const seqCounter = new Map<string, number>();
  const subscription = service.onDidDictation((event) => {
    if (!current || current.hostId !== event.attemptId) return;
    const mapped = mapVoiceDictationEvent(event, seqCounter);
    const { attemptId } = current;
    if (event.type === "error" || event.type === "final") current = undefined;
    onEvent?.({ ...mapped, attemptId });
  });
  const hostId = (id: string) => {
    if (!current || current.attemptId !== id) throw new Error("Inactive voice attempt");
    return current.hostId;
  };
  const port: DesktopAssistantDictationPort = {
    async startDictation({ attemptId, targetKey }) {
      // Rust 重启后计数器会复用，不能把上个进程的迟到字幕投给同名的新请求。
      current = { attemptId, hostId: randomUUID() };
      seqCounter.clear();
      await service.startDictation(current.hostId, targetKey);
    },
    async pushAudio({ attemptId, seq, pcm }) {
      await service.pushAudio(hostId(attemptId), seq, pcm);
    },
    async finishDictation({ attemptId }) {
      await service.finishDictation(hostId(attemptId));
    },
    async cancelDictation({ attemptId }) {
      if (current?.attemptId !== attemptId) return;
      const id = current.hostId;
      current = undefined;
      seqCounter.clear();
      await service.cancelDictation(id);
    },
  };
  return {
    port,
    dispose() {
      current = undefined;
      seqCounter.clear();
      subscription.dispose();
    },
  };
}
