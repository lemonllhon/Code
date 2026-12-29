interface Preview {
  load(data: string): Promise<void>;
  show(): void;
  destroy(): void;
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
