import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { VoiceInputAdapter } from "./voiceInputTypes.js";

import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { createVoiceHostAdapter } from "./voiceHostAdapter.js";
import { useVoiceInputStore } from "./voiceInputStore.js";

const VoiceInputAdapterContext = createContext<VoiceInputAdapter | null | undefined>(undefined);

/** 仅根连接可以注入语音服务。远控、远端 Host 连接不创建麦克风入口。 */
export function VoiceHostProvider({
  children,
  disabled,
}: {
  children: ReactNode;
  disabled?: boolean;
}) {
  const { voiceInputService } = useBaseWorkspaceServices();
  const service = disabled ? undefined : voiceInputService;
  const [adapter, setAdapter] = useState<VoiceInputAdapter | null>(null);
  useEffect(() => {
    if (!service) {
      setAdapter(null);
      return;
    }
    const next = createVoiceHostAdapter(service);
    setAdapter(next);
    void next.connect().catch(() => useVoiceInputStore.setState({ hostState: "failed" }));
    const refresh = () => void next.refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      next.dispose();
    };
  }, [service]);
  return (
    <VoiceInputAdapterContext.Provider value={service ? adapter : undefined}>
      {children}
    </VoiceInputAdapterContext.Provider>
  );
}

export function useVoiceInputSupported() {
  return useContext(VoiceInputAdapterContext) !== undefined;
}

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
  return useContext(VoiceInputAdapterContext) ?? null;
}
