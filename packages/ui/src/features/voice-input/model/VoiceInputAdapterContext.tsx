import { createContext, useContext, type ReactNode } from "react";
import type { VoiceInputAdapter } from "./voiceInputTypes.js";

const VoiceInputAdapterContext = createContext<VoiceInputAdapter | null>(null);

/**
 * 可选的语音后端适配器注入点：
 * - 生产前端当前默认不挂接后端，UI 会诚实提示等待基础 Host 语音服务接入。
 * - 后续 `IVoiceInputService` 与 Chromium E2E 可通过此 Provider 直接驱动完整交互。
 */
export function VoiceInputAdapterProvider({
  adapter,
  children,
}: {
  adapter: VoiceInputAdapter | null;
  children: ReactNode;
}) {
  return (
    <VoiceInputAdapterContext.Provider value={adapter}>
      {children}
    </VoiceInputAdapterContext.Provider>
  );
}

export function useOptionalVoiceInputAdapter(): VoiceInputAdapter | null {
  return useContext(VoiceInputAdapterContext);
}
