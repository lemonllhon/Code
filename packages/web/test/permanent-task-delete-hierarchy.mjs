import assert from "node:assert/strict";

export async function assertPermanentDeleteMenuDistinction(page) {
  const style = await page.evaluate(() => {
    const previousClass = document.documentElement.className;
    document.documentElement.className = "theme-kraft";
    try {
      const archiveItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find(
        (el) => el.textContent?.trim() === "归档任务",
      );
      const deleteItem = document.querySelector('[data-testid="task-delete-permanently"]');
      if (!archiveItem || !deleteItem) return null;
      const archiveComputed = getComputedStyle(archiveItem);
      const deleteComputed = getComputedStyle(deleteItem);
      return {
        archiveColor: archiveComputed.color,
        archiveWeight: Number(archiveComputed.fontWeight),
        deleteColor: deleteComputed.color,
        deleteWeight: Number(deleteComputed.fontWeight),
        hasIcon: Boolean(deleteItem.querySelector("svg")),
        precededBySeparator:
          archiveItem.previousElementSibling?.getAttribute("data-slot")?.includes("separator") ??
          false,
      };
    } finally {
      document.documentElement.className = previousClass;
    }
  });
  assert.ok(style, "彻底删除菜单项样式可读取");
  assert.ok(style.hasIcon, "彻底删除菜单项包含删除图标");
  assert.ok(style.precededBySeparator, "归档/彻底删除分组前有分隔线");
  assert.notEqual(style.deleteColor, style.archiveColor, "素笺褐主题下彻底删除与归档颜色明显区分");
  assert.ok(style.deleteWeight > style.archiveWeight, "彻底删除菜单项字重高于普通菜单项");
}

export async function assertPermanentDeleteDialogHierarchy(page, expectedTitle) {
  const hierarchy = await page.evaluate(async () => {
    const targetCard = document.querySelector('[data-testid="permanent-delete-task-target"]');
    const warning = document.querySelector('[data-testid="permanent-delete-task-warning"]');
    const safeScope = document.querySelector('[data-testid="permanent-delete-task-safe-scope"]');
    const highlights = warning ? Array.from(warning.querySelectorAll("span")) : [];
    if (!targetCard || !warning || !safeScope || highlights.length < 2) return null;
    const cardTitle = targetCard.querySelectorAll("span")[1];
    const dialog = targetCard.closest('[data-slot="dialog-content"]');
    const title = dialog.querySelector('[data-slot="dialog-title"]');
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    // 等缩放动画结束后按实际边界测量，避免把动画中的亚像素差异当成左右偏移。
    await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
    const shell = dialog.getBoundingClientRect();
    const insets = (element) => {
      const rect = element.getBoundingClientRect();
      return [Math.round(rect.left - shell.left), Math.round(shell.right - rect.right)];
    };
    return {
      insets: [title, targetCard, warning, safeScope, footer].map(insets),
      overflow: dialog.scrollWidth > dialog.clientWidth,
      targetTitle: cardTitle?.textContent?.trim(),
      targetTitleWeight: cardTitle ? Number(getComputedStyle(cardTitle).fontWeight) : 0,
      targetBorderWidth: getComputedStyle(targetCard).borderTopWidth,
      warningColor: getComputedStyle(warning).color,
      highlightColor: getComputedStyle(highlights[0]).color,
      highlightWeight: Number(getComputedStyle(highlights[0]).fontWeight),
      highlightTexts: highlights.map((el) => el.textContent?.trim()),
      safeScopeColor: getComputedStyle(safeScope).color,
      safeScopeBorderTop: getComputedStyle(safeScope).borderTopWidth,
    };
  });
  assert.ok(hierarchy, "彻底删除确认框包含三层结构化层级");
  for (const edges of hierarchy.insets) {
    assert.deepEqual(edges, [20, 20], "无关闭按钮时标题、正文和页脚左右边距应一致");
  }
  assert.equal(hierarchy.overflow, false);
  assert.equal(hierarchy.targetTitle, expectedTitle);
  assert.ok(hierarchy.targetTitleWeight >= 600);
  assert.notEqual(hierarchy.targetBorderWidth, "0px");
  assert.deepEqual(hierarchy.highlightTexts, ["永久删除", "删除后无法恢复"]);
  assert.ok(hierarchy.highlightWeight >= 600);
  assert.notEqual(hierarchy.highlightColor, hierarchy.warningColor);
  assert.notEqual(hierarchy.highlightColor, hierarchy.safeScopeColor);
  assert.notEqual(hierarchy.safeScopeBorderTop, "0px");
}
