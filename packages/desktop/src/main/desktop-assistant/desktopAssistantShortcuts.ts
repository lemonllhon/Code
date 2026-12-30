import {
  getDefaultShortcutBindings,
  parseShortcutBinding,
  serializeShortcutBinding,
} from "@lcode/shared";

export type DesktopAssistantShortcutCommandId =
  | "summonDesktopAssistant"
  | "desktopAssistantVoiceInput"
  | "desktopAssistantTakeOver";

export interface GlobalShortcutRegistryPort {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface DesktopAssistantShortcutHandlers {
  onSummon: () => void;
  onVoiceInput: () => void;
  onTakeOver: () => void;
}

export interface DesktopAssistantShortcutsStatus {
  summonRegistered: boolean;
  voiceRegistered: boolean;
  takeoverRegistered: boolean;
}

const ASSISTANT_SHORTCUT_IDS: readonly DesktopAssistantShortcutCommandId[] = [
  "summonDesktopAssistant",
  "desktopAssistantVoiceInput",
  "desktopAssistantTakeOver",
];

function normalizeSystemAccelerators(keys: readonly string[]): string[] {
  return [
    ...new Set(
      keys.flatMap((key) => {
        const parsed = parseShortcutBinding(key);
        if (
          !parsed ||
          parsed.altGr ||
          (!(parsed.cmdOrCtrl || parsed.ctrl || parsed.alt || parsed.shift) &&
            !/^F\d+$/u.test(parsed.key))
        ) {
          return [];
        }
        const normalized = serializeShortcutBinding(parsed);
        return normalized ? [normalized] : [];
      }),
    ),
  ];
}

/**
 * 桌面助手系统全局快捷键所有者（与快捷对话共用相同的 Electron globalShortcut 暂停/注销纪律）。
 *
 * - 保留 `openQuickConversation` 默认 `CmdOrCtrl+Alt+p`；
 * - 快捷键设置页进入录制态时暂停全部全局注册；
 * - 跨平台无可靠松键事件时，语音快捷键退回点击/再次按键切换录音，停录仅定稿入草稿、绝不自动发送。
 */
export function createDesktopAssistantShortcutOwner(
  port: GlobalShortcutRegistryPort,
  handlers: DesktopAssistantShortcutHandlers,
) {
  const registeredByKey = new Map<string, DesktopAssistantShortcutCommandId>();
  const requestedByCommand = new Map<DesktopAssistantShortcutCommandId, string[]>();
  let recording = false;

  const callbackFor = (id: DesktopAssistantShortcutCommandId): (() => void) => {
    if (id === "summonDesktopAssistant") return handlers.onSummon;
    if (id === "desktopAssistantVoiceInput") return handlers.onVoiceInput;
    return handlers.onTakeOver;
  };

  function apply(): void {
    const desired = new Map<string, DesktopAssistantShortcutCommandId>();
    if (!recording) {
      for (const id of ASSISTANT_SHORTCUT_IDS) {
        for (const key of requestedByCommand.get(id) ?? []) {
          if (!desired.has(key)) desired.set(key, id);
        }
      }
    }

    for (const [key, prevOwner] of Array.from(registeredByKey.entries())) {
      if (desired.get(key) !== prevOwner) {
        try {
          port.unregister(key);
        } catch (_unregisterIgnored) {
          // 退出或平台快捷键表已清理时忽略单键注销失败。
          void _unregisterIgnored;
        }
        registeredByKey.delete(key);
      }
    }

    for (const [key, owner] of desired.entries()) {
      if (registeredByKey.has(key)) continue;
      try {
        if (port.register(key, callbackFor(owner))) {
          registeredByKey.set(key, owner);
        }
      } catch (_registerFailed) {
        // 系统占用或平台不支持时不抛出，通过 status() 诚实反馈未注册。
        void _registerFailed;
      }
    }
  }

  function isCommandRegistered(id: DesktopAssistantShortcutCommandId): boolean {
    const req = requestedByCommand.get(id) ?? [];
    if (req.length === 0) return false;
    return req.every((key) => registeredByKey.get(key) === id);
  }

  return {
    configure(overrides: Record<string, string[]> | undefined, paused: boolean): void {
      for (const id of ASSISTANT_SHORTCUT_IDS) {
        const raw = overrides?.[id] ?? getDefaultShortcutBindings(id);
        requestedByCommand.set(id, normalizeSystemAccelerators(raw));
      }
      recording = paused;
      apply();
    },
    setRecording(paused: boolean): void {
      if (recording === paused) return;
      recording = paused;
      apply();
    },
    status(): DesktopAssistantShortcutsStatus {
      return {
        summonRegistered: isCommandRegistered("summonDesktopAssistant"),
        voiceRegistered: isCommandRegistered("desktopAssistantVoiceInput"),
        takeoverRegistered: isCommandRegistered("desktopAssistantTakeOver"),
      };
    },
    dispose(): void {
      for (const key of Array.from(registeredByKey.keys())) {
        try {
          port.unregister(key);
        } catch (_disposeUnregisterIgnored) {
          // 应用退出清理阶段忽略残留热键注销异常。
          void _disposeUnregisterIgnored;
        }
      }
      registeredByKey.clear();
    },
  };
}
