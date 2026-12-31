import type { Rectangle } from "electron";

function previewSize(area: Rectangle) {
  const width = Math.max(
    1,
    Math.min(360, Math.floor(area.width / 3), Math.floor((area.height * 16) / 9)),
  );
  const height = Math.max(1, Math.round((width * 9) / 16));
  return { width, height };
}

/** 按实际外框限制在工作区内，避免非整数 DPI 下每次拖动都按设计尺寸重新缩放。 */
export function constrainPreviewBounds(area: Rectangle, bounds: Rectangle): Rectangle {
  const { width, height } =
    bounds.width > area.width || bounds.height > area.height ? previewSize(area) : bounds;
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width,
    height,
  };
}

export function previewBounds(area: Rectangle, previous?: Rectangle): Rectangle {
  const { width, height } = previewSize(area);
  return constrainPreviewBounds(area, {
    x: previous?.x ?? area.x + area.width - width - 18,
    y: previous?.y ?? area.y + area.height - height - 18,
    width,
    height,
  });
}

interface Preview {
  load(data: string): Promise<void>;
  show(): void;
  destroy(): void;
  isFocused?(): boolean;
}

export function createPreviewController(create: () => Preview) {
  let current: Preview | undefined;
  let revision = 0;
  function hide() {
    revision++;
    const old = current;
    current = undefined;
    old?.destroy();
  }
  return {
    hide,
    isFocused() {
      return current?.isFocused?.() ?? false;
    },
    async show(data: string) {
      const target = (current ??= create());
      const version = ++revision;
      try {
        await target.load(data);
        // 焦点切换和结束事件可先于窗口加载完成，迟到的帧不能重新弹出。
        if (current === target && version === revision) target.show();
      } catch {
        if (current === target && version === revision) hide();
      }
    },
  };
}
