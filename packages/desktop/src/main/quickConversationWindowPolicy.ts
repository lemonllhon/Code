import {
  getDefaultShortcutBindings,
  parseShortcutBinding,
  serializeShortcutBinding,
  DESKTOP_PET_WINDOW_SIZE,
} from "@lcode/shared";
import type { QuickConversationWindowKind } from "@lcode/shared";

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export function clampQuickConversationBounds(
  bounds: Bounds,
  area: Bounds,
  kind: QuickConversationWindowKind = "chat",
  petScale = 1,
): Bounds {
  const width = Math.min(
    area.width,
    kind === "pet"
      ? Math.round(DESKTOP_PET_WINDOW_SIZE.width * petScale)
      : Math.max(360, Math.round(bounds.width)),
  );
  const height = Math.min(
    area.height,
    kind === "pet"
      ? Math.round(DESKTOP_PET_WINDOW_SIZE.height * petScale)
      : Math.max(320, Math.round(bounds.height)),
  );
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(Math.round(bounds.x), area.x + area.width - width)),
    y: Math.max(area.y, Math.min(Math.round(bounds.y), area.y + area.height - height)),
  };
}

export function createQuickConversationTargets() {
  const targets = new Map<number, { id: string; petWindowId?: string }>();
  const focusOrder: number[] = [];
  const focus = (ownerId: number) => {
    const previous = focusOrder.indexOf(ownerId);
    if (previous >= 0) focusOrder.splice(previous, 1);
    focusOrder.push(ownerId);
  };
  return {
    focus,
    set(ownerId: number, id: string, available: boolean, petWindowId?: string) {
      const previous = targets.get(ownerId);
      if (available) {
        if (previous?.id === id && previous.petWindowId === petWindowId) return false;
        targets.set(ownerId, { id, petWindowId });
        if (!focusOrder.includes(ownerId)) focus(ownerId);
      } else {
        if (previous?.id !== id) return false;
        targets.delete(ownerId);
      }
      return true;
    },
    matches(ownerId: number, id: string) {
      return targets.get(ownerId)?.id === id;
    },
    matchesPet(ownerId: number, windowId: string, targetId?: string) {
      const target = targets.get(ownerId);
      return target?.petWindowId === windowId && (targetId === undefined || target.id === targetId);
    },
    remove(ownerId: number) {
      targets.delete(ownerId);
      const index = focusOrder.indexOf(ownerId);
      if (index >= 0) focusOrder.splice(index, 1);
    },
    select() {
      for (const ownerId of [...focusOrder].reverse()) {
        const target = targets.get(ownerId);
        if (target) return { ownerId, id: target.id };
      }
      return null;
    },
  };
}

export function createQuickConversationShortcutOwner(
  port: {
    register(key: string, callback: () => void): boolean;
    unregister(key: string): void;
  },
  wake: () => void,
) {
  const registered = new Set<string>();
  let requested: string[] = [];
  let recording = false;
  const apply = (keys: string[], paused: boolean) => {
    const desired = paused ? [] : keys;
    for (const key of registered)
      if (!desired.includes(key)) {
        port.unregister(key);
        registered.delete(key);
      }
    for (const key of desired)
      if (!registered.has(key)) {
        try {
          if (port.register(key, wake)) registered.add(key);
        } catch {
          /* 原生不支持或键位占用通过状态返回，不能报成成功。 */
        }
      }
  };
  return {
    configure(overrides: Record<string, string[]> | undefined, paused: boolean) {
      const keys =
        overrides?.openQuickConversation ?? getDefaultShortcutBindings("openQuickConversation");
      requested = [
        ...new Set(
          keys.flatMap((key) => {
            const parsed = parseShortcutBinding(key);
            if (
              !parsed ||
              parsed.altGr ||
              (!(parsed.cmdOrCtrl || parsed.ctrl || parsed.alt || parsed.shift) &&
                !/^F\d+$/.test(parsed.key))
            )
              return [];
            const normalized = serializeShortcutBinding(parsed);
            return normalized ? [normalized] : [];
          }),
        ),
      ];
      recording = paused;
      apply(requested, recording);
    },
    setRecording(value: boolean) {
      recording = value;
      apply(requested, recording);
    },
    status() {
      return {
        shortcutRegistered: requested.length > 0 && registered.size === requested.length,
        shortcuts: [...requested],
      };
    },
    dispose() {
      for (const key of registered) port.unregister(key);
      registered.clear();
    },
  };
}
