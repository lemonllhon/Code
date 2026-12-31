import { useCallback, useEffect, useMemo, useState } from "react";
import {
  resolveDesktopAssistantSettings,
  type DesktopAssistantComponentManageRequest,
  type DesktopAssistantComponentManageResult,
  type DesktopAssistantComponentStatus,
  type DesktopAssistantOpenRequest,
  type DesktopAssistantOpenResult,
  type DesktopAssistantRuntimeSnapshot,
  type DesktopAssistantSettings,
  type DesktopAssistantSettingsPatch,
  type IPlatformService,
} from "@lcode/shared";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { logger } from "@/shared/lib/logger.js";

/**
 * 桌面助手 Renderer 侧状态投影与命令装配。
 *
 * 单一所有者：
 * - 运行态、组件探测与采音租约归 Desktop Main；
 * - 偏好配置归 ISettingService (`AppSettings.desktopAssistant`)。
 */
export function useDesktopAssistant(platform: IPlatformService) {
  const { settings, update } = useSettings();
  const supported = Boolean(
    platform.getDesktopAssistantSnapshot &&
    platform.openDesktopAssistant &&
    platform.checkDesktopAssistantComponent,
  );
  const preferences: DesktopAssistantSettings = useMemo(
    () => resolveDesktopAssistantSettings(settings?.desktopAssistant),
    [settings?.desktopAssistant],
  );
  const [snapshot, setSnapshot] = useState<DesktopAssistantRuntimeSnapshot | null>(null);
  const [checkingComponent, setCheckingComponent] = useState(false);
  const [managingComponent, setManagingComponent] = useState(false);
  const [recoveringBounds, setRecoveringBounds] = useState(false);
  const [opening, setOpening] = useState(false);
  const [savingPreferences, setSavingPreferences] = useState(false);

  useEffect(() => {
    if (!supported) {
      setSnapshot(null);
      return;
    }
    let cancelled = false;
    void platform
      .getDesktopAssistantSnapshot?.()
      .then((initial) => {
        if (!cancelled) setSnapshot(initial);
      })
      .catch((error: unknown) => {
        logger.warn("[desktop-assistant] 读取初始快照失败", {
          error: error instanceof Error ? error.message : String(error),
        });
      });

    const dispose = platform.onDesktopAssistantState?.((next) => {
      if (!cancelled) setSnapshot(next);
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [platform, supported]);

  const checkComponent = useCallback(async (): Promise<DesktopAssistantComponentStatus | null> => {
    if (!platform.checkDesktopAssistantComponent) return null;
    setCheckingComponent(true);
    try {
      const component = await platform.checkDesktopAssistantComponent();
      setSnapshot((prev) => (prev ? { ...prev, component } : prev));
      return component;
    } finally {
      setCheckingComponent(false);
    }
  }, [platform]);

  const openAssistant = useCallback(
    async (request?: DesktopAssistantOpenRequest): Promise<DesktopAssistantOpenResult> => {
      if (!platform.openDesktopAssistant) {
        return { ok: false, errorCode: "launch_failed", errorMessage: "not_supported" };
      }
      setOpening(true);
      try {
        const result = await platform.openDesktopAssistant(request);
        if (result.snapshot) setSnapshot(result.snapshot);
        return result;
      } finally {
        setOpening(false);
      }
    },
    [platform],
  );

  const closeAssistant = useCallback(async () => {
    await platform.closeDesktopAssistant?.();
  }, [platform]);

  const manageComponent = useCallback(
    async (
      request: DesktopAssistantComponentManageRequest,
    ): Promise<DesktopAssistantComponentManageResult | null> => {
      if (!platform.manageDesktopAssistantComponent) return null;
      setManagingComponent(true);
      try {
        const result = await platform.manageDesktopAssistantComponent(request);
        if (result.snapshot) setSnapshot(result.snapshot);
        return result;
      } finally {
        setManagingComponent(false);
      }
    },
    [platform],
  );

  const recoverBounds = useCallback(async (): Promise<DesktopAssistantRuntimeSnapshot | null> => {
    if (!platform.recoverDesktopAssistantBounds) return null;
    setRecoveringBounds(true);
    try {
      const next = await platform.recoverDesktopAssistantBounds();
      setSnapshot(next);
      return next;
    } finally {
      setRecoveringBounds(false);
    }
  }, [platform]);

  const updatePreferences = useCallback(
    async (patch: DesktopAssistantSettingsPatch) => {
      const next: DesktopAssistantSettings = resolveDesktopAssistantSettings({
        ...preferences,
        ...patch,
      });
      setSavingPreferences(true);
      try {
        await update({ desktopAssistant: next });
        if (patch.enabled === false) {
          await platform.closeDesktopAssistant?.();
        } else {
          // 偏好变更后触发一次配置摘要同步，让已运行的小窗实时获取最新 V2 行为开关。
          void platform.syncDesktopAssistantContext?.({});
        }
      } finally {
        setSavingPreferences(false);
      }
    },
    [platform, preferences, update],
  );

  return {
    supported,
    preferences,
    snapshot,
    checkingComponent,
    managingComponent,
    recoveringBounds,
    opening,
    savingPreferences,
    checkComponent,
    manageComponent,
    recoverBounds,
    openAssistant,
    closeAssistant,
    updatePreferences,
  };
}
