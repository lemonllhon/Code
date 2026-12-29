export type SettingsCardTarget = "voiceInput";

const SETTINGS_CARD_TARGET_INTENT_KEY = "lcode-settings-card-target-intent";
const SETTINGS_CARD_TARGET_EVENT = "lcode:settings-card-target";

export function writePendingSettingsCardTarget(target?: SettingsCardTarget): void {
  if (typeof window === "undefined") return;
  if (!target) {
    try {
      window.sessionStorage.removeItem(SETTINGS_CARD_TARGET_INTENT_KEY);
    } catch (storageError) {
      // sessionStorage 不可用时不影响设置页主流程，仅放弃持久化卡片定位意图。
      void storageError;
    }
    return;
  }
  try {
    window.sessionStorage.setItem(SETTINGS_CARD_TARGET_INTENT_KEY, target);
  } catch (storageError) {
    // 写入 sessionStorage 失败时仍通过同窗口事件定位已打开的设置页。
    void storageError;
  }
  window.dispatchEvent(
    new CustomEvent<{ cardTarget: SettingsCardTarget }>(SETTINGS_CARD_TARGET_EVENT, {
      detail: { cardTarget: target },
    }),
  );
}

export function consumePendingSettingsCardTarget(): SettingsCardTarget | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(SETTINGS_CARD_TARGET_INTENT_KEY);
  } catch (storageError) {
    // 读取 sessionStorage 失败视为无待消费定位意图，不影响设置页渲染。
    void storageError;
    return undefined;
  }
  if (raw !== null) {
    try {
      window.sessionStorage.removeItem(SETTINGS_CARD_TARGET_INTENT_KEY);
    } catch (storageError) {
      // 移除失败不影响本次返回，不阻断卡片聚焦。
      void storageError;
    }
  }
  return raw === "voiceInput" ? raw : undefined;
}

export function addSettingsCardTargetListener(
  listener: (target: SettingsCardTarget) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<{ cardTarget?: SettingsCardTarget }>).detail;
    if (detail?.cardTarget === "voiceInput") {
      listener(detail.cardTarget);
    }
  };
  window.addEventListener(SETTINGS_CARD_TARGET_EVENT, handler);
  return () => window.removeEventListener(SETTINGS_CARD_TARGET_EVENT, handler);
}
