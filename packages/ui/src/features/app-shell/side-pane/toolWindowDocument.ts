/** 独立工具窗口只复制展示资源，业务代码和连接仍由 opener 持有。 */
export function synchronizeToolWindowDocument(
  source: Document,
  target: Document,
  transparent = false,
) {
  const base = target.createElement("base");
  base.href = source.baseURI;
  target.head.append(base);
  const styleNodes = new Map<Element, HTMLElement>();
  const copyStyles = () => {
    const nodes = Array.from(source.head.querySelectorAll('style, link[rel="stylesheet"]'));
    for (const [node, clone] of styleNodes) {
      if (!nodes.includes(node)) {
        clone.remove();
        styleNodes.delete(node);
      }
    }
    for (const node of nodes) {
      let clone = styleNodes.get(node);
      if (!clone) {
        clone = node.cloneNode(true) as HTMLElement;
        styleNodes.set(node, clone);
      }
      const attributes = new Map(Array.from(node.attributes, (attr) => [attr.name, attr.value]));
      if (node.tagName === "LINK") attributes.set("href", (node as HTMLLinkElement).href);
      for (const attr of Array.from(clone.attributes))
        if (!attributes.has(attr.name)) clone.removeAttribute(attr.name);
      for (const [name, value] of attributes)
        if (clone.getAttribute(name) !== value) clone.setAttribute(name, value);
      if (node.tagName === "STYLE" && clone.textContent !== node.textContent)
        clone.textContent = node.textContent;
    }
    // 流式内容会动态增添样式；全量重建 link 会反复卸载基础 CSS，引起快捷窗无样式闪烁。
    // 只有资源顺序实际变化时才移动节点，未变化的 stylesheet 保持连接和加载状态。
    let next: Node | null = null;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const clone = styleNodes.get(nodes[i]!)!;
      if (clone.parentNode !== target.head || clone.nextSibling !== next)
        target.head.insertBefore(clone, next);
      next = clone;
    }
  };
  const copyTheme = () => {
    for (const name of ["class", "style", "lang", "dir"]) {
      const value = source.documentElement.getAttribute(name);
      if (value === null) target.documentElement.removeAttribute(name);
      else target.documentElement.setAttribute(name, value);
    }
    target.body.style.cssText = "margin:0;height:100vh;overflow:hidden";
    if (transparent) {
      // 原生桌宠的透明底独立于复制样式的加载和回收时序。
      target.documentElement.style.setProperty("background", "transparent", "important");
      target.body.style.setProperty("background", "transparent", "important");
    }
  };
  copyStyles();
  copyTheme();
  const styles = new MutationObserver(copyStyles);
  const theme = new MutationObserver(copyTheme);
  styles.observe(source.head, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  theme.observe(source.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "lang", "dir"],
  });
  return () => {
    styles.disconnect();
    theme.disconnect();
    for (const clone of styleNodes.values()) clone.remove();
    base.remove();
  };
}
